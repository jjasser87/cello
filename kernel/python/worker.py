#!/usr/bin/env python3
"""Cello Python kernel worker — NDJSON over stdin/stdout.

Stdlib-only boot. Optional matplotlib / pandas enhance Plot and Data panels
when installed; missing extras soft-fail without blocking Console / Env.
"""

from __future__ import annotations

import ast
import base64
import io
import json
import os
import re
import signal
import sys
import time
import traceback
import types
from typing import Any

# Cap Data-panel payloads so large frames stay responsive.
CELLO_MAX_TABLE_ROWS = 250
CELLO_ENV_VECTOR_MAX = 40
CELLO_ENV_LIST_MAX = 30
CELLO_ENV_TABLE_ROWS = 20
CELLO_ENV_TABLE_COLS = 12
CELLO_ENV_STRING_MAX = 2000
CELLO_ENV_SCALAR_MAX = 500

# User namespace for cell eval (persists across cells until reset).
USER_NS: dict[str, Any] = {}
STATE: dict[str, Any] = {
    "logs": [],
    "plot": None,
    "table": None,
    "last_visible": None,
    "has_project_cwd": False,
}


def emit(obj: dict[str, Any]) -> None:
    # Write UTF-8 bytes so Windows code pages cannot UnicodeEncodeError on logs
    # (e.g. bridge paths / non-ASCII previews) and fatal-exit the worker.
    line = json.dumps(obj, ensure_ascii=False, default=str) + "\n"
    sys.stdout.buffer.write(line.encode("utf-8"))
    sys.stdout.buffer.flush()


def emit_fatal(message: str) -> None:
    emit({"type": "fatal", "error": message})
    sys.exit(2)


def clear_artifacts() -> None:
    STATE["logs"] = []
    STATE["plot"] = None
    STATE["table"] = None
    STATE["last_visible"] = None


def append_log(*parts: Any) -> None:
    bits: list[str] = []
    for part in parts:
        if part is None:
            bits.append("None")
        elif isinstance(part, (str, int, float, bool)):
            bits.append(str(part))
        else:
            bits.append(repr(part))
    STATE["logs"].append(" ".join(bits))


class _Console:
    def log(self, *args: Any) -> None:
        append_log(*args)

    def warn(self, *args: Any) -> None:
        append_log("warn:", *args)

    def error(self, *args: Any) -> None:
        append_log("error:", *args)


_PLOT_KINDS = {
    "bar",
    "line",
    "scatter",
    "hist",
    "density",
    "box",
    "violin",
    "heatmap",
}


def _as_num_list(values: Any) -> list[float]:
    return [float(v) if _is_finite_number(v) else 0.0 for v in list(values or [])]


def _as_str_list(values: Any) -> list[str]:
    return [str(x) for x in list(values or [])]


def _parse_series(series: Any) -> list[dict[str, Any]] | None:
    if series is None:
        return None
    items = series
    if isinstance(series, dict):
        items = [series]
    if not isinstance(items, list):
        raise TypeError("cello.plot() series must be a list of series objects")
    out: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        row: dict[str, Any] = {}
        if isinstance(item.get("name"), str) and item["name"].strip():
            row["name"] = item["name"].strip()
        if isinstance(item.get("color"), str) and item["color"].strip():
            row["color"] = item["color"].strip()
        if item.get("labels") is not None:
            row["labels"] = _as_str_list(item.get("labels"))
        if item.get("values") is not None:
            row["values"] = _as_num_list(item.get("values"))
        if item.get("x") is not None:
            row["x"] = _as_num_list(item.get("x"))
        if item.get("y") is not None:
            row["y"] = _as_num_list(item.get("y"))
        out.append(row)
    return out or None


def _parse_groups(groups: Any) -> list[dict[str, Any]] | None:
    if groups is None:
        return None
    items = groups
    if isinstance(groups, dict):
        items = [groups]
    if not isinstance(items, list):
        raise TypeError("cello.plot() groups must be a list of {name, values}")
    out: list[dict[str, Any]] = []
    for i, item in enumerate(items):
        if not isinstance(item, dict) or item.get("values") is None:
            continue
        name = item.get("name")
        out.append(
            {
                "name": name.strip() if isinstance(name, str) and name.strip() else f"Group {i + 1}",
                "values": _as_num_list(item.get("values")),
            }
        )
    return out or None


def _parse_matrix(matrix: Any) -> list[list[float]] | None:
    if matrix is None:
        return None
    if not isinstance(matrix, (list, tuple)):
        raise TypeError("cello.plot() matrix must be a list of rows")
    return [_as_num_list(row) for row in matrix]


def _parse_facets(facets: Any) -> list[dict[str, Any]] | None:
    if facets is None:
        return None
    if not isinstance(facets, list):
        raise TypeError("cello.plot() facets must be a list")
    out: list[dict[str, Any]] = []
    for item in facets:
        if not isinstance(item, dict):
            continue
        row: dict[str, Any] = {
            "labels": _as_str_list(item.get("labels")),
            "values": _as_num_list(item.get("values")),
        }
        if isinstance(item.get("title"), str) and item["title"].strip():
            row["title"] = item["title"].strip()
        if item.get("x") is not None:
            row["x"] = _as_num_list(item.get("x"))
        if item.get("y") is not None:
            row["y"] = _as_num_list(item.get("y"))
        groups = _parse_groups(item.get("groups"))
        if groups:
            row["groups"] = groups
        matrix = _parse_matrix(item.get("matrix"))
        if matrix:
            row["matrix"] = matrix
        if item.get("xLabels") is not None:
            row["xLabels"] = _as_str_list(item.get("xLabels"))
        if item.get("yLabels") is not None:
            row["yLabels"] = _as_str_list(item.get("yLabels"))
        out.append(row)
    return out or None


def _set_plot(
    *,
    title: str = "Plot",
    kind: str = "bar",
    labels: list[Any] | None = None,
    values: list[Any] | None = None,
    x: list[Any] | None = None,
    y: list[Any] | None = None,
    series: Any = None,
    groups: Any = None,
    matrix: Any = None,
    x_labels: list[Any] | None = None,
    y_labels: list[Any] | None = None,
    x_label: str | None = None,
    y_label: str | None = None,
    colors: list[Any] | None = None,
    theme: str | None = None,
    legend: bool | None = None,
    bins: float | None = None,
    facets: Any = None,
    image_data: str | None = None,
) -> dict[str, Any]:
    if image_data:
        plot = {
            "title": title or "Plot",
            "kind": "image",
            "labels": [],
            "values": [],
            "imageData": image_data,
        }
        STATE["plot"] = plot
        return plot

    kind_chr = kind if kind in _PLOT_KINDS else ("line" if kind == "line" else "bar")
    labels_list = _as_str_list(labels)
    values_list = _as_num_list(values)
    if labels_list and values_list and len(labels_list) != len(values_list):
        raise ValueError("cello.plot() labels and values must be the same length")

    x_list = _as_num_list(x) if x is not None else None
    y_list = _as_num_list(y) if y is not None else None
    if x_list is not None and y_list is not None and len(x_list) != len(y_list):
        raise ValueError("cello.plot() x and y must be the same length")

    series_list = _parse_series(series)
    groups_list = _parse_groups(groups)
    matrix_list = _parse_matrix(matrix)
    facets_list = _parse_facets(facets)

    has_label_values = bool(labels_list) and len(labels_list) == len(values_list)
    has_values = bool(values_list)
    has_xy = bool(x_list) and bool(y_list)
    has_series = bool(series_list)
    has_groups = bool(groups_list)
    has_matrix = bool(matrix_list)
    has_facets = bool(facets_list)

    if kind_chr in ("bar", "line"):
        ok = has_label_values or has_series or has_facets
    elif kind_chr == "scatter":
        ok = has_xy or has_series or has_facets
    elif kind_chr in ("hist", "density"):
        ok = has_values or has_series or has_facets
    elif kind_chr in ("box", "violin"):
        ok = has_groups or has_facets
    elif kind_chr == "heatmap":
        ok = has_matrix or has_facets
    else:
        ok = False
    if not ok:
        raise ValueError(
            f'cello.plot() missing data for kind="{kind_chr}" '
            "(need labels+values, x/y, values, groups, matrix, series, or facets)"
        )

    plot: dict[str, Any] = {
        "title": title or "Plot",
        "kind": kind_chr,
        "labels": labels_list,
        "values": values_list,
    }
    if has_xy:
        plot["x"] = x_list
        plot["y"] = y_list
    if series_list:
        plot["series"] = series_list
    if groups_list:
        plot["groups"] = groups_list
    if matrix_list:
        plot["matrix"] = matrix_list
    if x_labels is not None:
        plot["xLabels"] = _as_str_list(x_labels)
    if y_labels is not None:
        plot["yLabels"] = _as_str_list(y_labels)
    if isinstance(x_label, str) and x_label.strip():
        plot["xLabel"] = x_label.strip()
    if isinstance(y_label, str) and y_label.strip():
        plot["yLabel"] = y_label.strip()
    if colors is not None:
        plot["colors"] = _as_str_list(colors)
    if isinstance(theme, str) and theme.strip():
        plot["theme"] = theme.strip()
    if legend is not None:
        plot["legend"] = bool(legend)
    if bins is not None and _is_finite_number(bins) and float(bins) > 0:
        plot["bins"] = int(float(bins))
    if facets_list:
        plot["facets"] = facets_list

    STATE["plot"] = plot
    return plot


def _is_finite_number(value: Any) -> bool:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return False
    return n == n and n not in (float("inf"), float("-inf"))


def _set_table_artifact(rows: Any, name: str = "data") -> dict[str, Any]:
    table_name = name.strip() if isinstance(name, str) and name.strip() else "data"
    normalized = normalize_rows(rows)
    table = {
        "name": table_name,
        "columns": normalized["columns"],
        "rows": normalized["rows"],
    }
    STATE["table"] = table
    return table


class _Cello:
    def plot(self, spec: Any = None, **kwargs: Any) -> dict[str, Any]:
        fields = dict(kwargs)
        if isinstance(spec, dict):
            merged = dict(spec)
            merged.update({k: v for k, v in kwargs.items() if v is not None})
            fields = merged
        elif spec is not None:
            raise TypeError("cello.plot() expects a dict plot spec")
        return _set_plot(
            title=str(fields["title"]) if fields.get("title") else "Plot",
            kind=str(fields["kind"]) if fields.get("kind") else "bar",
            labels=fields.get("labels"),
            values=fields.get("values"),
            x=fields.get("x"),
            y=fields.get("y"),
            series=fields.get("series"),
            groups=fields.get("groups"),
            matrix=fields.get("matrix"),
            x_labels=fields.get("xLabels"),
            y_labels=fields.get("yLabels"),
            x_label=fields.get("xLabel") if isinstance(fields.get("xLabel"), str) else None,
            y_label=fields.get("yLabel") if isinstance(fields.get("yLabel"), str) else None,
            colors=fields.get("colors"),
            theme=fields.get("theme") if isinstance(fields.get("theme"), str) else None,
            legend=fields.get("legend") if isinstance(fields.get("legend"), bool) else None,
            bins=fields.get("bins"),
            facets=fields.get("facets"),
        )

    def table(self, rows: Any, name: str = "data") -> dict[str, Any]:
        table_name = name.strip() if isinstance(name, str) and name.strip() else "data"
        USER_NS[table_name] = rows
        return _set_table_artifact(rows, table_name)

    def export(self, rows: Any, name: str = "data") -> dict[str, Any]:
        return cello_bridge_export(rows, name)

    def register(self, rows: Any, name: str = "data") -> dict[str, Any]:
        return cello_bridge_export(rows, name)

    def load(self, name: str) -> Any:
        """Import a bridge table (Python cannot use `import` as an attribute)."""
        return cello_bridge_import(name)


CONSOLE = _Console()
CELLO = _Cello()

BRIDGE_FORMAT = "cello-bridge"
BRIDGE_VERSION = 1
BRIDGE_DIR = os.path.join(".cello", "bridge")


def sanitize_bridge_name(name: Any) -> str:
    raw = str(name).strip() if name is not None else ""
    if not raw:
        raise ValueError("cello.export/load requires a non-empty name")
    safe = re.sub(r"[^A-Za-z0-9._-]+", "_", raw)
    safe = re.sub(r"^\.+", "", safe)
    if not safe:
        raise ValueError(f"Invalid bridge name: {raw}")
    return safe[:64]


def bridge_dir_path() -> str:
    if not STATE.get("has_project_cwd"):
        fallback = os.environ.get("CELLO_BRIDGE_FALLBACK_DIR", "").strip()
        if fallback:
            return fallback
    return BRIDGE_DIR


def bridge_file_path(name: Any) -> str:
    return os.path.join(bridge_dir_path(), f"{sanitize_bridge_name(name)}.json")


def rows_to_native(columns: list[str], rows: list[Any]) -> list[dict[str, Any]]:
    cols = [str(c) for c in columns]
    out: list[dict[str, Any]] = []
    for item in rows:
        row: dict[str, Any] = {}
        src = item if isinstance(item, dict) else {}
        for col in cols:
            row[col] = src.get(col)
        out.append(row)
    return out


def cello_bridge_export(rows: Any, name: str = "data") -> dict[str, Any]:
    table_name = name.strip() if isinstance(name, str) and name.strip() else "data"
    safe_name = sanitize_bridge_name(table_name)
    USER_NS[safe_name] = rows
    table = _set_table_artifact(rows, safe_name)
    # Full-fidelity bridge export — never silently truncate at the Data preview cap.
    full = normalize_rows(rows, max_rows=None)
    doc = {
        "format": BRIDGE_FORMAT,
        "version": BRIDGE_VERSION,
        "name": safe_name,
        "columns": full["columns"],
        "rows": full["rows"],
        "exportedAt": int(time.time() * 1000),
        "sourceLanguage": "python",
    }
    target_dir = bridge_dir_path()
    os.makedirs(target_dir, exist_ok=True)
    path = bridge_file_path(safe_name)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, allow_nan=False)
    append_log(f"cello.export -> {path.replace(chr(92), '/')}")
    return table


def cello_bridge_import(name: str) -> Any:
    path = bridge_file_path(name)
    if not os.path.isfile(path):
        raise FileNotFoundError(f"Bridge table not found: {path.replace(chr(92), '/')}")
    with open(path, encoding="utf-8") as fh:
        doc = json.load(fh)
    if not isinstance(doc, dict) or doc.get("format") != BRIDGE_FORMAT:
        raise ValueError("Not a cello-bridge table document")
    if int(doc.get("version", -1)) != BRIDGE_VERSION:
        raise ValueError(f"Unsupported cello-bridge version: {doc.get('version')}")
    table_name = sanitize_bridge_name(doc.get("name") or name)
    columns = [str(c) for c in (doc.get("columns") or [])]
    rows_raw = doc.get("rows") if isinstance(doc.get("rows"), list) else []
    native = rows_to_native(columns, rows_raw)
    # Prefer pandas DataFrame when available so downstream cells feel natural.
    try:
        import pandas as pd  # type: ignore

        frame = pd.DataFrame(native, columns=columns)
        USER_NS[table_name] = frame
        _set_table_artifact(frame, table_name)
        append_log(f"cello.load <- {path.replace(chr(92), '/')}")
        return frame
    except Exception:
        USER_NS[table_name] = native
        _set_table_artifact(native, table_name)
        append_log(f"cello.load <- {path.replace(chr(92), '/')}")
        return native


def reset_user_ns() -> None:
    USER_NS.clear()
    USER_NS.update(
        {
            "console": CONSOLE,
            "cello": CELLO,
            "__name__": "__cello__",
            "__builtins__": __builtins__,
        }
    )
    clear_artifacts()


def is_tabular(value: Any) -> bool:
    if value is None:
        return False
    # pandas DataFrame / Series without requiring pandas at import time.
    mod = type(value).__module__
    name = type(value).__name__
    if mod.startswith("pandas") and name in {"DataFrame", "Series"}:
        return True
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return True
    return False


def tabular_fingerprint(value: Any) -> dict[str, Any]:
    try:
        if type(value).__name__ == "DataFrame" and type(value).__module__.startswith("pandas"):
            return {
                "nrow": int(getattr(value, "shape", (0, 0))[0]),
                "ncol": int(getattr(value, "shape", (0, 0))[1]),
                "class": "DataFrame",
            }
        if type(value).__name__ == "Series" and type(value).__module__.startswith("pandas"):
            return {
                "nrow": int(getattr(value, "shape", (0,))[0]),
                "ncol": 1,
                "class": "Series",
            }
    except Exception:
        pass
    if isinstance(value, list):
        cols: set[str] = set()
        for row in value[:50]:
            if isinstance(row, dict):
                cols.update(str(k) for k in row.keys())
        return {"nrow": len(value), "ncol": len(cols), "class": "list[dict]"}
    return {"nrow": 0, "ncol": 0, "class": type(value).__name__}


def user_names() -> list[str]:
    hidden = {"console", "cello", "__name__", "__builtins__"}
    return sorted(n for n in USER_NS if n not in hidden and not n.startswith("_"))


def snapshot_tabular_env() -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for name in user_names():
        value = USER_NS.get(name)
        if is_tabular(value):
            out[name] = tabular_fingerprint(value)
    return out


def scalarize(value: Any) -> Any:
    if value is None:
        return None
    if type(value).__name__ == "NAType":
        return None
    if hasattr(value, "item") and callable(value.item):
        try:
            value = value.item()
        except Exception:
            pass
    if value is None:
        return None
    # JSON forbids NaN and +/-Infinity; normalize to null across kernels.
    if isinstance(value, float):
        import math

        if math.isnan(value) or math.isinf(value):
            return None
        return value
    if isinstance(value, (str, int, bool)):
        return value
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)


def normalize_rows(input_value: Any, max_rows: int | None = CELLO_MAX_TABLE_ROWS) -> dict[str, Any]:
    if input_value is None:
        return {"columns": [], "rows": []}

    # pandas DataFrame
    if type(input_value).__name__ == "DataFrame" and type(input_value).__module__.startswith(
        "pandas"
    ):
        columns = [str(c) for c in list(input_value.columns)]
        total = int(len(input_value))
        take = total if max_rows is None else min(total, max_rows)
        rows = []
        for i in range(take):
            row = input_value.iloc[i]
            rows.append({col: scalarize(row[col]) for col in columns})
        return {"columns": columns, "rows": rows}

    # pandas Series
    if type(input_value).__name__ == "Series" and type(input_value).__module__.startswith(
        "pandas"
    ):
        total = int(len(input_value))
        take = total if max_rows is None else min(total, max_rows)
        rows = [{"value": scalarize(input_value.iloc[i])} for i in range(take)]
        return {"columns": ["value"], "rows": rows}

    if isinstance(input_value, list) and input_value and isinstance(input_value[0], dict):
        columns: list[str] = []
        seen: set[str] = set()
        for item in input_value:
            if isinstance(item, dict):
                for key in item.keys():
                    name = str(key)
                    if name not in seen:
                        seen.add(name)
                        columns.append(name)
        take = len(input_value) if max_rows is None else min(len(input_value), max_rows)
        rows = []
        for item in input_value[:take]:
            row = {}
            for col in columns:
                row[col] = scalarize(item.get(col) if isinstance(item, dict) else None)
            rows.append(row)
        return {"columns": columns, "rows": rows}

    if isinstance(input_value, (list, tuple)):
        vals = list(input_value) if max_rows is None else list(input_value)[:max_rows]
        return {
            "columns": ["value"],
            "rows": [{"value": scalarize(v)} for v in vals],
        }

    return {"columns": [], "rows": []}


def truncate_chars(text: str, max_chars: int) -> dict[str, Any]:
    if len(text) <= max_chars:
        return {"text": text, "truncated": False}
    keep = max(0, max_chars - 1)
    return {"text": text[:keep] + "…", "truncated": True}


def preview_value(value: Any) -> dict[str, str]:
    if value is None:
        return {"kind": "null", "preview": "None"}
    if isinstance(value, bool):
        return {"kind": "boolean", "preview": "True" if value else "False"}
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return {"kind": "number", "preview": str(value)}
    if isinstance(value, str):
        return {"kind": "string", "preview": json.dumps(value)}
    if isinstance(value, (types.FunctionType, types.BuiltinFunctionType, types.MethodType)):
        name = getattr(value, "__name__", "") or ""
        return {"kind": "function", "preview": f"{name}()" if name else "ƒ()"}
    if type(value).__name__ == "DataFrame" and type(value).__module__.startswith("pandas"):
        shape = getattr(value, "shape", (0, 0))
        return {"kind": "object", "preview": f"DataFrame({shape[0]} × {shape[1]})"}
    if type(value).__name__ == "Series" and type(value).__module__.startswith("pandas"):
        shape = getattr(value, "shape", (0,))
        return {"kind": "array", "preview": f"Series({shape[0]})"}
    if isinstance(value, list):
        return {"kind": "array", "preview": f"list({len(value)})"}
    if isinstance(value, dict):
        keys = list(value.keys())
        shown = ", ".join(str(k) for k in keys[:4])
        if len(keys) > 4:
            shown += ", …"
        return {"kind": "object", "preview": f"{{{shown}}}"}
    if isinstance(value, tuple):
        return {"kind": "array", "preview": f"tuple({len(value)})"}
    return {"kind": "object", "preview": type(value).__name__}


def detail_for(value: Any) -> dict[str, Any] | None:
    if value is None:
        return {"form": "scalar", "text": "None"}
    if isinstance(value, bool):
        return {"form": "scalar", "text": "True" if value else "False"}
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        text = truncate_chars(str(value), CELLO_ENV_SCALAR_MAX)["text"]
        return {"form": "scalar", "text": text}
    if isinstance(value, str):
        truncated = truncate_chars(value, CELLO_ENV_STRING_MAX)
        return {"form": "scalar", "text": truncated["text"]}
    if isinstance(value, (types.FunctionType, types.BuiltinFunctionType, types.MethodType)):
        name = getattr(value, "__name__", "") or "function"
        return {"form": "function", "text": f"{name}()"}
    if type(value).__name__ == "DataFrame" and type(value).__module__.startswith("pandas"):
        total_rows = int(getattr(value, "shape", (0, 0))[0])
        total_cols = int(getattr(value, "shape", (0, 0))[1])
        columns = [str(c) for c in list(value.columns)[:CELLO_ENV_TABLE_COLS]]
        row_take = min(total_rows, CELLO_ENV_TABLE_ROWS)
        rows = []
        for i in range(row_take):
            row = value.iloc[i]
            rows.append({col: scalarize(row[col]) for col in columns})
        return {
            "form": "table",
            "columns": columns,
            "rows": rows,
            "truncated": total_rows > row_take or total_cols > len(columns),
            "totalRows": total_rows,
            "totalCols": total_cols,
        }
    if isinstance(value, (list, tuple)):
        total = len(value)
        take = min(total, CELLO_ENV_VECTOR_MAX)
        return {
            "form": "vector",
            "values": [str(scalarize(v)) for v in value[:take]],
            "truncated": total > take,
            "total": total,
        }
    if isinstance(value, dict):
        keys = list(value.keys())
        total = len(keys)
        take = min(total, CELLO_ENV_LIST_MAX)
        entries = []
        for key in keys[:take]:
            preview = preview_value(value[key])["preview"]
            entries.append({"name": str(key), "preview": preview})
        return {
            "form": "list",
            "entries": entries,
            "truncated": total > take,
            "total": total,
        }
    text = truncate_chars(repr(value), CELLO_ENV_STRING_MAX)
    return {"form": "summary", "text": text["text"], "tooLarge": text["truncated"]}


def snapshot_env() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for name in user_names():
        value = USER_NS.get(name)
        preview = preview_value(value)
        binding: dict[str, Any] = {
            "name": name,
            "kind": preview["kind"],
            "preview": preview["preview"],
        }
        detail = detail_for(value)
        if detail is not None:
            binding["detail"] = detail
        out.append(binding)
    return out


def capture_matplotlib_png() -> str | None:
    try:
        import matplotlib

        matplotlib.use("Agg", force=False)
        import matplotlib.pyplot as plt
    except Exception:
        return None
    try:
        fig = plt.gcf()
        if fig is None:
            return None
        # Skip empty default figure with no artists.
        if not fig.get_axes():
            return None
        buf = io.BytesIO()
        fig.savefig(buf, format="png", bbox_inches="tight")
        plt.close(fig)
        data = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:image/png;base64,{data}"
    except Exception:
        return None


def assigned_names(code: str) -> list[str]:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return []
    names: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name):
                    names.append(target.id)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names.append(node.target.id)
        elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name):
            names.append(node.target.id)
    return names


def capture_native_table(code: str, visible: Any, before: dict[str, dict[str, Any]]) -> bool:
    if is_tabular(visible):
        match_name = None
        for name in user_names():
            if USER_NS.get(name) is visible:
                match_name = name
                break
        _set_table_artifact(visible, match_name or "result")
        return True

    after = snapshot_tabular_env()
    changed: list[str] = []
    for name, fingerprint in after.items():
        prev = before.get(name)
        if prev is None or prev != fingerprint:
            changed.append(name)

    assigned = [n for n in assigned_names(code) if n in after]
    candidates = list(dict.fromkeys([*changed, *assigned]))
    if not candidates:
        return False
    chosen = candidates[-1]
    value = USER_NS.get(chosen)
    if not is_tabular(value):
        return False
    _set_table_artifact(value, chosen)
    return True


class _StdoutCapture(io.TextIOBase):
    def write(self, s: str) -> int:  # type: ignore[override]
        if not s:
            return 0
        for line in s.splitlines():
            if line != "":
                append_log(line)
        return len(s)

    def flush(self) -> None:
        return None


def run_eval(req: dict[str, Any]) -> dict[str, Any]:
    clear_artifacts()
    code = str(req.get("code") or "")
    cell_id = str(req.get("cellId") or "")
    err: str | None = None
    interrupted = False
    before = snapshot_tabular_env()
    visible: Any = None

    # Ensure matplotlib uses a non-interactive backend when available.
    try:
        import matplotlib

        matplotlib.use("Agg")
    except Exception:
        pass

    old_stdout, old_stderr = sys.stdout, sys.stderr
    capture = _StdoutCapture()
    try:
        sys.stdout = capture  # type: ignore[assignment]
        sys.stderr = capture  # type: ignore[assignment]
        try:
            tree = ast.parse(code, mode="exec")
            body = tree.body
            if body and isinstance(body[-1], ast.Expr):
                *stmts, last = body
                if stmts:
                    exec(
                        compile(ast.Module(body=stmts, type_ignores=[]), "<cello>", "exec"),
                        USER_NS,
                        USER_NS,
                    )
                visible = eval(
                    compile(ast.Expression(last.value), "<cello>", "eval"),
                    USER_NS,
                    USER_NS,
                )
                STATE["last_visible"] = visible
                if visible is not None:
                    # Mirror REPL display for the last expression.
                    append_log(repr(visible))
            else:
                exec(compile(tree, "<cello>", "exec"), USER_NS, USER_NS)
        except KeyboardInterrupt:
            interrupted = True
            append_log("KeyboardInterrupt")
        except Exception:
            err = traceback.format_exc(limit=8).rstrip()
    finally:
        sys.stdout = old_stdout
        sys.stderr = old_stderr

    if STATE["plot"] is None:
        image = capture_matplotlib_png()
        if image:
            _set_plot(title="Plot", image_data=image)

    if STATE["table"] is None and err is None:
        try:
            capture_native_table(code, visible, before)
        except Exception:
            pass

    plot = STATE["plot"]
    if isinstance(plot, dict):
        plot = {**plot, "cellId": cell_id}
    table = STATE["table"]
    if isinstance(table, dict):
        table = {**table, "cellId": cell_id}

    return {
        "type": "result",
        "id": req.get("id"),
        "logs": list(STATE["logs"]),
        "plot": plot,
        "table": table,
        "env": snapshot_env(),
        "error": err,
        "interrupted": interrupted,
    }


def run_complete(req: dict[str, Any]) -> dict[str, Any]:
    # Completions deferred — keep the shared op without faking rich results.
    return {
        "type": "completions",
        "id": req.get("id"),
        "prefix": "",
        "items": [],
        "error": None,
    }


def handle_cwd(req: dict[str, Any]) -> dict[str, Any]:
    target = req.get("path")
    err: str | None = None
    if isinstance(target, str) and target.strip():
        try:
            os.chdir(target.strip())
            STATE["has_project_cwd"] = True
        except Exception as exc:
            err = str(exc)
    else:
        STATE["has_project_cwd"] = False
    return {
        "type": "result",
        "id": req.get("id"),
        "logs": [],
        "plot": None,
        "table": None,
        "env": [],
        "error": err,
        "cwd": os.getcwd().replace("\\", "/"),
    }


def main() -> None:
    # The host may inherit SIGINT=ignore (nohup / background launch); Cancel needs it live.
    signal.signal(signal.SIGINT, signal.default_int_handler)
    reset_user_ns()
    version = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    emit({"type": "ready", "language": "python", "version": version})

    # Binary-safe line reads so Windows code pages do not reinterpret NDJSON.
    stdin = sys.stdin.buffer
    while True:
        try:
            raw = stdin.readline()
        except KeyboardInterrupt:
            # Late SIGINT after an eval finished — nothing to cancel.
            continue
        if not raw:
            break
        try:
            line = raw.decode("utf-8")
        except UnicodeDecodeError:
            line = raw.decode("utf-8", errors="replace")
        if line.startswith("\ufeff"):
            line = line[1:]
        line = line.strip()
        if not line:
            continue

        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            emit(
                {
                    "type": "result",
                    "id": None,
                    "error": "invalid request",
                    "logs": [],
                    "plot": None,
                    "table": None,
                    "env": [],
                }
            )
            continue

        if not isinstance(req, dict) or "op" not in req:
            emit(
                {
                    "type": "result",
                    "id": None,
                    "error": "invalid request",
                    "logs": [],
                    "plot": None,
                    "table": None,
                    "env": [],
                }
            )
            continue

        op = req.get("op")
        if op == "ping":
            emit({"type": "pong", "id": req.get("id")})
            continue
        if op == "cwd":
            emit(handle_cwd(req))
            continue
        if op == "reset":
            reset_user_ns()
            emit(
                {
                    "type": "result",
                    "id": req.get("id"),
                    "logs": ["Kernel cleared."],
                    "plot": None,
                    "table": None,
                    "env": [],
                    "error": None,
                }
            )
            continue
        if op == "eval":
            try:
                emit(run_eval(req))
            except KeyboardInterrupt:
                emit(
                    {
                        "type": "result",
                        "id": req.get("id"),
                        "logs": list(STATE["logs"]),
                        "plot": STATE["plot"],
                        "table": STATE["table"],
                        "env": snapshot_env(),
                        "error": None,
                        "interrupted": True,
                    }
                )
            except Exception as exc:
                emit(
                    {
                        "type": "result",
                        "id": req.get("id"),
                        "logs": list(STATE["logs"]),
                        "plot": STATE["plot"],
                        "table": STATE["table"],
                        "env": snapshot_env(),
                        "error": str(exc),
                    }
                )
            continue
        if op == "complete":
            try:
                emit(run_complete(req))
            except Exception as exc:
                emit(
                    {
                        "type": "completions",
                        "id": req.get("id"),
                        "prefix": "",
                        "items": [],
                        "error": str(exc),
                    }
                )
            continue

        emit(
            {
                "type": "result",
                "id": req.get("id"),
                "error": f"unknown op: {op}",
                "logs": [],
                "plot": None,
                "table": None,
                "env": [],
            }
        )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        emit_fatal(str(exc))
