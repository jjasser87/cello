# Cello R kernel worker — NDJSON over stdin/stdout.
# Requires jsonlite (installed into kernel/r/.lib by the Node host on first start).

emit_fatal <- function(message) {
  # Minimal JSON without jsonlite so boot failures still parse on the host.
  escaped <- gsub("\\", "\\\\", as.character(message)[1], fixed = TRUE)
  escaped <- gsub('"', '\\"', escaped, fixed = TRUE)
  escaped <- gsub("\r", "\\r", escaped, fixed = TRUE)
  escaped <- gsub("\n", "\\n", escaped, fixed = TRUE)
  cat(sprintf('{"type":"fatal","error":"%s"}\n', escaped))
  flush(stdout())
  quit(status = 2)
}

if (!requireNamespace("jsonlite", quietly = TRUE)) {
  emit_fatal("jsonlite is required for the Cello R kernel")
}

suppressPackageStartupMessages(library(jsonlite, quietly = TRUE))

.cello_state <- new.env(parent = emptyenv())
.cello_state$logs <- character(0)
.cello_state$plot <- NULL
.cello_state$table <- NULL
.cello_state$native_plotted <- FALSE
.cello_state$last_visible <- NULL
.cello_state$has_project_cwd <- FALSE
# Cap Data-panel payloads so large frames stay responsive.
.CELLO_MAX_TABLE_ROWS <- 250L
# Inline Environment preview caps (smaller than Data-panel table capture).
.CELLO_ENV_VECTOR_MAX <- 40L
.CELLO_ENV_LIST_MAX <- 30L
.CELLO_ENV_TABLE_ROWS <- 20L
.CELLO_ENV_TABLE_COLS <- 12L
.CELLO_ENV_STRING_MAX <- 2000L
.CELLO_ENV_SCALAR_MAX <- 500L

clear_artifacts <- function() {
  .cello_state$logs <- character(0)
  .cello_state$plot <- NULL
  .cello_state$table <- NULL
  .cello_state$native_plotted <- FALSE
  .cello_state$last_visible <- NULL
}

append_log <- function(...) {
  parts <- lapply(list(...), function(x) {
    if (is.null(x)) {
      "NULL"
    } else if (is.atomic(x) && length(x) <= 1) {
      if (length(x) == 0) "" else as.character(x[[1]])
    } else if (is.atomic(x)) {
      paste(as.character(x), collapse = " ")
    } else {
      paste(capture.output(print(x)), collapse = " ")
    }
  })
  line <- paste(unlist(parts), collapse = " ")
  .cello_state$logs <- c(.cello_state$logs, line)
}

# Mirror of JS console helpers for familiar cell code.
console <- list(
  log = function(...) append_log(...),
  warn = function(...) append_log("warn:", ...),
  error = function(...) append_log("error:", ...)
)

cello_plot_kinds <- c(
  "bar", "line", "scatter", "hist", "density", "box", "violin", "heatmap"
)

cello_as_num_list <- function(x) {
  if (is.null(x)) return(NULL)
  vals <- as.numeric(unlist(x))
  vals[!is.finite(vals)] <- 0
  as.list(unname(vals))
}

cello_as_chr_list <- function(x) {
  if (is.null(x)) return(NULL)
  as.list(as.character(unlist(x)))
}

cello_parse_series <- function(series) {
  if (is.null(series)) return(NULL)
  if (!is.list(series)) stop("cello.plot() series must be a list of series objects")
  # Single unnamed series dict → wrap
  if (!is.null(series$values) || !is.null(series$x) || !is.null(series$y)) {
    series <- list(series)
  }
  out <- list()
  for (item in series) {
    if (!is.list(item)) next
    row <- list()
    if (!is.null(item$name) && nzchar(as.character(item$name)[1])) {
      row$name <- as.character(item$name)[1]
    }
    if (!is.null(item$color) && nzchar(as.character(item$color)[1])) {
      row$color <- as.character(item$color)[1]
    }
    if (!is.null(item$labels)) row$labels <- cello_as_chr_list(item$labels)
    if (!is.null(item$values)) row$values <- cello_as_num_list(item$values)
    if (!is.null(item$x)) row$x <- cello_as_num_list(item$x)
    if (!is.null(item$y)) row$y <- cello_as_num_list(item$y)
    out[[length(out) + 1]] <- row
  }
  if (length(out) == 0) NULL else out
}

cello_parse_groups <- function(groups) {
  if (is.null(groups)) return(NULL)
  if (!is.list(groups)) stop("cello.plot() groups must be a list of {name, values}")
  if (!is.null(groups$values)) groups <- list(groups)
  out <- list()
  i <- 0
  for (item in groups) {
    if (!is.list(item) || is.null(item$values)) next
    i <- i + 1
    name <- if (!is.null(item$name) && nzchar(as.character(item$name)[1])) {
      as.character(item$name)[1]
    } else {
      paste0("Group ", i)
    }
    out[[length(out) + 1]] <- list(name = name, values = cello_as_num_list(item$values))
  }
  if (length(out) == 0) NULL else out
}

cello_parse_matrix <- function(mat) {
  if (is.null(mat)) return(NULL)
  if (is.matrix(mat) || is.data.frame(mat)) {
    mat <- as.matrix(mat)
    rows <- lapply(seq_len(nrow(mat)), function(i) cello_as_num_list(mat[i, ]))
    return(rows)
  }
  if (!is.list(mat)) stop("cello.plot() matrix must be a matrix or list of rows")
  lapply(mat, function(row) cello_as_num_list(row))
}

cello_parse_facets <- function(facets) {
  if (is.null(facets)) return(NULL)
  if (!is.list(facets)) stop("cello.plot() facets must be a list")
  out <- list()
  for (item in facets) {
    if (!is.list(item)) next
    row <- list(
      labels = if (is.null(item$labels)) list() else cello_as_chr_list(item$labels),
      values = if (is.null(item$values)) list() else cello_as_num_list(item$values)
    )
    if (!is.null(item$title) && nzchar(as.character(item$title)[1])) {
      row$title <- as.character(item$title)[1]
    }
    if (!is.null(item$x)) row$x <- cello_as_num_list(item$x)
    if (!is.null(item$y)) row$y <- cello_as_num_list(item$y)
    if (!is.null(item$groups)) row$groups <- cello_parse_groups(item$groups)
    if (!is.null(item$matrix)) row$matrix <- cello_parse_matrix(item$matrix)
    if (!is.null(item$xLabels)) row$xLabels <- cello_as_chr_list(item$xLabels)
    if (!is.null(item$yLabels)) row$yLabels <- cello_as_chr_list(item$yLabels)
    out[[length(out) + 1]] <- row
  }
  if (length(out) == 0) NULL else out
}

cello <- list(
  plot = function(
    spec = NULL,
    ...,
    title = NULL,
    kind = NULL,
    labels = NULL,
    values = NULL,
    x = NULL,
    y = NULL,
    series = NULL,
    groups = NULL,
    matrix = NULL,
    xLabels = NULL,
    yLabels = NULL,
    xLabel = NULL,
    yLabel = NULL,
    colors = NULL,
    theme = NULL,
    legend = NULL,
    bins = NULL,
    facets = NULL
  ) {
    pick <- function(name, current) {
      if (!is.null(current)) return(current)
      if (!is.null(spec) && is.list(spec) && !is.null(spec[[name]])) return(spec[[name]])
      dots <- list(...)
      if (!is.null(dots[[name]])) return(dots[[name]])
      NULL
    }

    if (!is.null(spec) && !is.list(spec)) {
      stop("cello.plot() expects a list/object plot spec")
    }

    title <- pick("title", title)
    kind <- pick("kind", kind)
    labels <- pick("labels", labels)
    values <- pick("values", values)
    x <- pick("x", x)
    y <- pick("y", y)
    series <- pick("series", series)
    groups <- pick("groups", groups)
    matrix <- pick("matrix", matrix)
    xLabels <- pick("xLabels", xLabels)
    yLabels <- pick("yLabels", yLabels)
    xLabel <- pick("xLabel", xLabel)
    yLabel <- pick("yLabel", yLabel)
    colors <- pick("colors", colors)
    theme <- pick("theme", theme)
    legend <- pick("legend", legend)
    bins <- pick("bins", bins)
    facets <- pick("facets", facets)

    kind_chr <- if (is.null(kind) || !nzchar(as.character(kind)[1])) {
      "bar"
    } else {
      as.character(kind)[1]
    }
    if (!(kind_chr %in% cello_plot_kinds)) {
      # Backward compatible: unknown → bar (except explicit line)
      kind_chr <- if (identical(kind_chr, "line")) "line" else "bar"
    }

    title <- if (is.null(title) || !nzchar(as.character(title)[1])) {
      "Plot"
    } else {
      as.character(title)[1]
    }

    labels_list <- if (is.null(labels)) list() else cello_as_chr_list(labels)
    values_list <- if (is.null(values)) list() else cello_as_num_list(values)
    if (length(labels_list) > 0 && length(values_list) > 0 &&
        length(labels_list) != length(values_list)) {
      stop("cello.plot() labels and values must be the same length")
    }

    series_list <- cello_parse_series(series)
    groups_list <- cello_parse_groups(groups)
    matrix_list <- cello_parse_matrix(matrix)
    facets_list <- cello_parse_facets(facets)
    x_list <- cello_as_num_list(x)
    y_list <- cello_as_num_list(y)
    if (!is.null(x_list) && !is.null(y_list) && length(x_list) != length(y_list)) {
      stop("cello.plot() x and y must be the same length")
    }

    has_label_values <- length(labels_list) > 0 && length(labels_list) == length(values_list)
    has_values <- length(values_list) > 0
    has_xy <- !is.null(x_list) && !is.null(y_list) && length(x_list) > 0
    has_series <- !is.null(series_list)
    has_groups <- !is.null(groups_list)
    has_matrix <- !is.null(matrix_list)
    has_facets <- !is.null(facets_list)

    ok <- if (kind_chr %in% c("bar", "line")) {
      has_label_values || has_series || has_facets
    } else if (identical(kind_chr, "scatter")) {
      has_xy || has_series || has_facets
    } else if (kind_chr %in% c("hist", "density")) {
      has_values || has_series || has_facets
    } else if (kind_chr %in% c("box", "violin")) {
      has_groups || has_facets
    } else if (identical(kind_chr, "heatmap")) {
      has_matrix || has_facets
    } else {
      FALSE
    }
    if (!ok) {
      stop(paste0(
        "cello.plot() missing data for kind=\"", kind_chr,
        "\" (need labels+values, x/y, values, groups, matrix, series, or facets)"
      ))
    }

    plot <- list(
      title = title,
      kind = kind_chr,
      labels = labels_list,
      values = values_list
    )
    if (has_xy) {
      plot$x <- x_list
      plot$y <- y_list
    }
    if (has_series) plot$series <- series_list
    if (has_groups) plot$groups <- groups_list
    if (has_matrix) plot$matrix <- matrix_list
    if (!is.null(xLabels)) plot$xLabels <- cello_as_chr_list(xLabels)
    if (!is.null(yLabels)) plot$yLabels <- cello_as_chr_list(yLabels)
    if (!is.null(xLabel) && nzchar(as.character(xLabel)[1])) plot$xLabel <- as.character(xLabel)[1]
    if (!is.null(yLabel) && nzchar(as.character(yLabel)[1])) plot$yLabel <- as.character(yLabel)[1]
    if (!is.null(colors)) plot$colors <- cello_as_chr_list(colors)
    if (!is.null(theme) && nzchar(as.character(theme)[1])) plot$theme <- as.character(theme)[1]
    if (!is.null(legend)) plot$legend <- isTRUE(as.logical(legend)[1])
    if (!is.null(bins) && is.finite(as.numeric(bins)[1])) plot$bins <- as.numeric(bins)[1]
    if (has_facets) plot$facets <- facets_list

    .cello_state$plot <- plot
    invisible(.cello_state$plot)
  },
  table = function(rows, name = "data") {
    table_name <- if (is.null(name) || !nzchar(as.character(name)[1])) {
      "data"
    } else {
      as.character(name)[1]
    }
    assign(table_name, rows, envir = .GlobalEnv)
    set_table_artifact(rows, table_name)
    invisible(.cello_state$table)
  },
  # Cross-kernel tabular handoff → `.cello/bridge/<name>.json` (not shared memory).
  export = function(rows, name = "data") {
    cello_bridge_export(rows, name)
  },
  register = function(rows, name = "data") {
    cello_bridge_export(rows, name)
  },
  load = function(name) {
    cello_bridge_import(name)
  },
  import = function(name) {
    cello_bridge_import(name)
  }
)

is_tabular <- function(value) {
  if (is.null(value)) return(FALSE)
  # data.frame covers tibbles / data.table; matrices are rectangular too.
  is.data.frame(value) || is.matrix(value)
}

tabular_fingerprint <- function(value) {
  list(
    nrow = as.integer(nrow(value))[1],
    ncol = as.integer(ncol(value))[1],
    class = paste(class(value), collapse = "/")
  )
}

snapshot_tabular_env <- function() {
  out <- list()
  for (name in user_names()) {
    value <- tryCatch(
      get(name, envir = .GlobalEnv, inherits = FALSE),
      error = function(e) NULL
    )
    if (is_tabular(value)) {
      out[[name]] <- tabular_fingerprint(value)
    }
  }
  out
}

# Prefer the last `name <- …` assignment that matches candidates.
# Bare `=` is ignored — it is usually a named argument (data.frame, list, …).
pick_tabular_name <- function(code, candidates) {
  candidates <- as.character(candidates)
  candidates <- candidates[nzchar(candidates)]
  if (length(candidates) == 0L) return(NULL)
  if (length(candidates) == 1L) return(candidates[[1]])

  last_hit <- NULL
  for (name in candidates) {
    # Word-boundary-ish: start or non-name char before the symbol.
    pattern <- paste0("(^|[^A-Za-z0-9._])", name, "\\s*<-")
    hits <- gregexpr(pattern, code, perl = TRUE)[[1]]
    if (!identical(hits[[1]], -1L)) {
      pos <- max(hits)
      if (is.null(last_hit) || pos >= last_hit$pos) {
        last_hit <- list(name = name, pos = pos)
      }
    }
  }
  if (!is.null(last_hit)) return(last_hit$name)
  # Fallback: last candidate in sorted order (stable, deterministic).
  sort(candidates)[[length(candidates)]]
}

set_table_artifact <- function(value, name = "data") {
  table_name <- if (is.null(name) || !nzchar(as.character(name)[1])) {
    "data"
  } else {
    as.character(name)[1]
  }
  normalized <- normalize_rows(value)
  .cello_state$table <- list(
    name = table_name,
    columns = as.list(normalized$columns),
    rows = normalized$rows
  )
  invisible(.cello_state$table)
}

# Capture data.frame / tibble / matrix results without an explicit cello.table().
# Explicit cello.table() always wins (caller checks .cello_state$table is NULL).
capture_native_table <- function(code, visible_value, before_tabular) {
  if (!is.null(visible_value) && is_tabular(visible_value)) {
    # Prefer a GlobalEnv binding that is identical to the visible value.
    match_name <- NULL
    for (name in user_names()) {
      value <- tryCatch(
        get(name, envir = .GlobalEnv, inherits = FALSE),
        error = function(e) NULL
      )
      if (!is.null(value) && identical(value, visible_value)) {
        match_name <- name
        break
      }
    }
    set_table_artifact(visible_value, if (is.null(match_name)) "result" else match_name)
    return(invisible(TRUE))
  }

  after <- snapshot_tabular_env()
  changed <- character(0)
  for (name in names(after)) {
    prev <- before_tabular[[name]]
    if (is.null(prev) || !identical(prev, after[[name]])) {
      changed <- c(changed, name)
    }
  }

  # Include tabular bindings assigned with `<-` in this cell even when the
  # fingerprint is unchanged, so re-running a create/load cell still opens Data.
  assigned <- character(0)
  for (name in names(after)) {
    pattern <- paste0("(^|[^A-Za-z0-9._])", name, "\\s*<-")
    hits <- gregexpr(pattern, code, perl = TRUE)[[1]]
    if (!identical(hits[[1]], -1L)) {
      assigned <- c(assigned, name)
    }
  }

  candidates <- unique(c(changed, assigned))
  if (length(candidates) == 0L) return(invisible(FALSE))

  chosen <- pick_tabular_name(code, candidates)
  if (is.null(chosen)) return(invisible(FALSE))
  value <- tryCatch(
    get(chosen, envir = .GlobalEnv, inherits = FALSE),
    error = function(e) NULL
  )
  if (!is_tabular(value)) return(invisible(FALSE))
  set_table_artifact(value, chosen)
  invisible(TRUE)
}

normalize_rows <- function(input, max_rows = .CELLO_MAX_TABLE_ROWS) {
  cap <- function(total) {
    if (is.null(max_rows)) seq_len(total) else seq_len(min(total, max_rows))
  }

  if (is.null(input)) {
    return(list(columns = character(0), rows = list()))
  }

  if (is.data.frame(input)) {
    columns <- names(input)
    if (is.null(columns)) columns <- character(0)
    n <- nrow(input)
    if (is.null(n) || is.na(n)) n <- 0L
    take <- cap(n)
    rows <- lapply(take, function(i) {
      row <- list()
      for (col in columns) {
        row[[col]] <- scalarize(input[[col]][[i]])
      }
      row
    })
    return(list(columns = columns, rows = rows))
  }

  if (is.matrix(input)) {
    columns <- colnames(input)
    if (is.null(columns)) columns <- paste0("V", seq_len(ncol(input)))
    n <- nrow(input)
    if (is.null(n) || is.na(n)) n <- 0L
    take <- cap(n)
    rows <- lapply(take, function(i) {
      row <- list()
      for (j in seq_along(columns)) {
        row[[columns[[j]]]] <- scalarize(input[i, j])
      }
      row
    })
    return(list(columns = columns, rows = rows))
  }

  if (is.list(input) && length(input) > 0 && is.list(input[[1]]) && !is.data.frame(input[[1]])) {
    columns <- unique(unlist(lapply(input, names)))
    if (is.null(columns)) columns <- character(0)
    take <- cap(length(input))
    rows <- lapply(input[take], function(item) {
      row <- list()
      for (col in columns) {
        row[[col]] <- scalarize(item[[col]])
      }
      row
    })
    return(list(columns = as.character(columns), rows = rows))
  }

  if (is.atomic(input) || is.list(input)) {
    vals <- as.list(input)
    if (!is.null(max_rows) && length(vals) > max_rows) {
      vals <- vals[seq_len(max_rows)]
    }
    rows <- lapply(vals, function(v) list(value = scalarize(v)))
    return(list(columns = "value", rows = rows))
  }

  list(columns = character(0), rows = list())
}

scalarize <- function(value) {
  if (is.null(value) || length(value) == 0) return(NULL)
  if (length(value) > 1) return(paste(as.character(value), collapse = ", "))
  if (is.logical(value) || is.numeric(value) || is.character(value)) {
    if (is.na(value)) return(NULL)
    if (is.numeric(value) && !is.finite(value)) return(NULL)
    return(unname(value[[1]]))
  }
  paste(as.character(value), collapse = " ")
}

preview_value <- function(value) {
  if (is.null(value)) return(list(kind = "null", preview = "NULL"))
  if (is.function(value)) {
    return(list(kind = "function", preview = "function()"))
  }
  if (is.data.frame(value)) {
    return(list(
      kind = "object",
      preview = sprintf("data.frame(%d × %d)", nrow(value), ncol(value))
    ))
  }
  if (is.matrix(value)) {
    return(list(
      kind = "array",
      preview = sprintf("matrix(%d × %d)", nrow(value), ncol(value))
    ))
  }
  if (is.list(value) && !is.data.frame(value)) {
    nms <- names(value)
    if (is.null(nms)) {
      return(list(kind = "object", preview = sprintf("list(%d)", length(value))))
    }
    shown <- paste(utils::head(nms, 4), collapse = ", ")
    if (length(nms) > 4) shown <- paste0(shown, ", …")
    return(list(kind = "object", preview = paste0("list(", shown, ")")))
  }
  if (is.atomic(value) && length(value) > 1) {
    return(list(
      kind = "array",
      preview = sprintf("%s[%d]", typeof(value), length(value))
    ))
  }
  if (is.numeric(value)) return(list(kind = "number", preview = as.character(value[[1]])))
  if (is.character(value)) {
    return(list(kind = "string", preview = as.character(toJSON(value[[1]], auto_unbox = TRUE))))
  }
  if (is.logical(value)) {
    return(list(kind = "boolean", preview = if (isTRUE(value[[1]])) "TRUE" else "FALSE"))
  }
  list(kind = "string", preview = paste(as.character(value), collapse = " "))
}

truncate_chars <- function(text, max_chars) {
  text <- as.character(text)[[1]]
  if (is.na(text)) return(list(text = "NA", truncated = FALSE))
  n <- nchar(text, type = "chars", allowNA = TRUE)
  if (is.na(n)) n <- nchar(text, type = "bytes")
  if (n <= max_chars) return(list(text = text, truncated = FALSE))
  keep <- max(0L, max_chars - 1L)
  list(text = paste0(substr(text, 1L, keep), "…"), truncated = TRUE)
}

format_env_item <- function(value) {
  if (is.null(value)) return("NULL")
  if (is.function(value)) return("function()")
  if (is.data.frame(value)) {
    return(sprintf("data.frame(%d × %d)", nrow(value), ncol(value)))
  }
  if (is.matrix(value)) {
    return(sprintf("matrix(%d × %d)", nrow(value), ncol(value)))
  }
  if (is.list(value)) return(sprintf("list(%d)", length(value)))
  if (is.atomic(value) && length(value) > 1) {
    return(sprintf("%s[%d]", typeof(value), length(value)))
  }
  if (length(value) == 0) return(paste0(typeof(value), "(0)"))
  sc <- scalarize(value)
  if (is.null(sc)) return("NA")
  truncate_chars(as.character(sc), 80L)$text
}

detail_table <- function(value) {
  total_rows <- as.integer(nrow(value))[1]
  total_cols <- as.integer(ncol(value))[1]
  if (is.na(total_rows)) total_rows <- 0L
  if (is.na(total_cols)) total_cols <- 0L

  columns <- if (is.data.frame(value)) {
    names(value)
  } else {
    colnames(value)
  }
  if (is.null(columns)) columns <- paste0("V", seq_len(total_cols))
  columns <- as.character(columns)

  col_take <- min(length(columns), .CELLO_ENV_TABLE_COLS)
  row_take <- min(total_rows, .CELLO_ENV_TABLE_ROWS)
  shown_cols <- columns[seq_len(col_take)]

  rows <- list()
  if (row_take > 0L && col_take > 0L) {
    rows <- lapply(seq_len(row_take), function(i) {
      row <- list()
      for (col in shown_cols) {
        cell <- if (is.data.frame(value)) {
          scalarize(value[[col]][[i]])
        } else {
          j <- match(col, columns)
          scalarize(value[i, j])
        }
        row[[col]] <- cell
      }
      row
    })
  }

  truncated <- total_rows > row_take || length(columns) > col_take
  list(
    form = "table",
    columns = as.list(shown_cols),
    rows = rows,
    truncated = truncated,
    totalRows = total_rows,
    totalCols = length(columns)
  )
}

detail_value <- function(value) {
  if (is.null(value)) return(list(form = "scalar", text = "NULL"))

  if (is.function(value)) {
    args <- tryCatch({
      paste(names(formals(value)), collapse = ", ")
    }, error = function(e) "")
    text <- if (nzchar(args)) paste0("function(", args, ")") else "function()"
    return(list(form = "function", text = text))
  }

  if (is.data.frame(value) || is.matrix(value)) {
    return(detail_table(value))
  }

  if (is.list(value)) {
    total <- length(value)
    take <- min(total, .CELLO_ENV_LIST_MAX)
    nms <- names(value)
    entries <- lapply(seq_len(take), function(i) {
      label <- if (!is.null(nms) && nzchar(nms[[i]])) nms[[i]] else as.character(i)
      list(name = label, preview = format_env_item(value[[i]]))
    })
    return(list(
      form = "list",
      entries = entries,
      truncated = total > take,
      total = total
    ))
  }

  if (is.atomic(value) && length(value) > 1) {
    total <- length(value)
    take <- min(total, .CELLO_ENV_VECTOR_MAX)
    values <- vapply(
      seq_len(take),
      function(i) {
        sc <- scalarize(value[[i]])
        if (is.null(sc)) "NA" else as.character(sc)
      },
      character(1)
    )
    return(list(
      form = "vector",
      values = as.list(values),
      truncated = total > take,
      total = total
    ))
  }

  if (is.character(value) && length(value) == 1) {
    raw <- as.character(value[[1]])
    cut <- truncate_chars(raw, .CELLO_ENV_STRING_MAX)
    if (isTRUE(cut$truncated)) {
      return(list(form = "summary", text = cut$text, tooLarge = TRUE))
    }
    return(list(
      form = "scalar",
      text = as.character(toJSON(cut$text, auto_unbox = TRUE))
    ))
  }

  if (is.numeric(value) || is.logical(value) || is.complex(value)) {
    sc <- scalarize(value)
    text <- if (is.null(sc)) "NA" else as.character(sc)
    return(list(form = "scalar", text = text))
  }

  raw <- tryCatch(
    paste(as.character(value), collapse = " "),
    error = function(e) class(value)[[1]]
  )
  cut <- truncate_chars(raw, .CELLO_ENV_SCALAR_MAX)
  if (isTRUE(cut$truncated)) {
    return(list(form = "summary", text = cut$text, tooLarge = TRUE))
  }
  list(form = "scalar", text = cut$text)
}

# Dot-name wrappers so cells can call cello.plot / cello.table like the JS helpers.
cello.plot <- function(...) cello$plot(...)
cello.table <- function(...) cello$table(...)
cello.export <- function(...) cello$export(...)
cello.register <- function(...) cello$register(...)
cello.load <- function(...) cello$load(...)
cello.import <- function(...) cello$import(...)

# --- Polyglot bridge (R ↔ Python ↔ Julia) ------------------------------------
.CELLO_BRIDGE_FORMAT <- "cello-bridge"
.CELLO_BRIDGE_VERSION <- 1L
.CELLO_BRIDGE_DIR <- file.path(".cello", "bridge")

sanitize_bridge_name <- function(name) {
  raw <- as.character(name)[1]
  if (is.null(raw) || is.na(raw) || !nzchar(raw)) {
    stop("cello.export/import requires a non-empty name")
  }
  safe <- gsub("[^A-Za-z0-9._-]+", "_", raw, perl = TRUE)
  safe <- sub("^[.]+", "", safe)
  if (!nzchar(safe)) stop(sprintf("Invalid bridge name: %s", raw))
  if (nchar(safe) > 64L) safe <- substr(safe, 1L, 64L)
  safe
}

bridge_dir_path <- function() {
  if (!isTRUE(.cello_state$has_project_cwd)) {
    fallback <- Sys.getenv("CELLO_BRIDGE_FALLBACK_DIR", unset = "")
    if (nzchar(fallback)) return(fallback)
  }
  .CELLO_BRIDGE_DIR
}

bridge_file_path <- function(name) {
  file.path(bridge_dir_path(), paste0(sanitize_bridge_name(name), ".json"))
}

rows_to_data_frame <- function(columns, rows) {
  cols <- as.character(unlist(columns))
  if (length(cols) == 0L) {
    return(data.frame())
  }
  n <- length(rows)
  out <- list()
  for (col in cols) {
    values <- vector("list", n)
    for (i in seq_len(n)) {
      row <- rows[[i]]
      values[[i]] <- if (is.null(row) || is.null(row[[col]])) {
        NA
      } else {
        row[[col]]
      }
    }
    atomic <- unlist(values, recursive = FALSE, use.names = FALSE)
    if (length(atomic) != n) {
      atomic <- vapply(
        values,
        function(v) if (is.null(v) || length(v) == 0L) NA_character_ else as.character(v)[1],
        character(1)
      )
    }
    out[[col]] <- atomic
  }
  as.data.frame(out, stringsAsFactors = FALSE, check.names = FALSE)
}

cello_bridge_export <- function(rows, name = "data") {
  table_name <- if (is.null(name) || !nzchar(as.character(name)[1])) {
    "data"
  } else {
    as.character(name)[1]
  }
  safe_name <- sanitize_bridge_name(table_name)
  assign(safe_name, rows, envir = .GlobalEnv)
  set_table_artifact(rows, safe_name)
  # Full-fidelity bridge export — never silently truncate at the Data preview cap.
  normalized <- normalize_rows(rows, max_rows = NULL)
  doc <- list(
    format = .CELLO_BRIDGE_FORMAT,
    version = .CELLO_BRIDGE_VERSION,
    name = safe_name,
    columns = as.list(normalized$columns),
    rows = normalized$rows,
    exportedAt = as.numeric(Sys.time()) * 1000,
    sourceLanguage = "r"
  )
  target_dir <- bridge_dir_path()
  dir.create(target_dir, recursive = TRUE, showWarnings = FALSE)
  path <- bridge_file_path(safe_name)
  jsonlite::write_json(doc, path, auto_unbox = TRUE, null = "null", digits = NA)
  append_log(paste0("cello.export -> ", gsub("\\\\", "/", path)))
  invisible(.cello_state$table)
}

cello_bridge_import <- function(name) {
  path <- bridge_file_path(name)
  if (!file.exists(path)) {
    stop(sprintf("Bridge table not found: %s", gsub("\\\\", "/", path)))
  }
  doc <- jsonlite::fromJSON(path, simplifyVector = FALSE)
  if (!identical(doc$format, .CELLO_BRIDGE_FORMAT)) {
    stop("Not a cello-bridge table document")
  }
  if (!identical(as.integer(doc$version)[1], .CELLO_BRIDGE_VERSION)) {
    stop(sprintf("Unsupported cello-bridge version: %s", as.character(doc$version)))
  }
  table_name <- if (!is.null(doc$name) && nzchar(as.character(doc$name)[1])) {
    sanitize_bridge_name(doc$name)
  } else {
    sanitize_bridge_name(name)
  }
  df <- rows_to_data_frame(doc$columns, doc$rows)
  assign(table_name, df, envir = .GlobalEnv)
  set_table_artifact(df, table_name)
  append_log(paste0("cello.import <- ", gsub("\\\\", "/", path)))
  df
}

# Frozen after worker bootstrap; user Env / Reset only touch names outside this set.
.WORKER_NAMES <- NULL

user_names <- function() {
  names <- ls(envir = .GlobalEnv, all.names = FALSE)
  sort(setdiff(names, .WORKER_NAMES))
}

snapshot_env <- function() {
  lapply(user_names(), function(name) {
    value <- get(name, envir = .GlobalEnv, inherits = FALSE)
    pv <- preview_value(value)
    detail <- tryCatch(
      detail_value(value),
      error = function(e) {
        list(form = "summary", text = conditionMessage(e), tooLarge = FALSE)
      }
    )
    list(name = name, kind = pv$kind, preview = pv$preview, detail = detail)
  })
}

emit <- function(payload) {
  line <- toJSON(payload, auto_unbox = TRUE, null = "null", digits = NA)
  cat(line, "\n", sep = "")
  flush(stdout())
}

reset_kernel <- function() {
  objs <- user_names()
  if (length(objs)) rm(list = objs, envir = .GlobalEnv)
  clear_artifacts()
}

# R's parse(text=) rejects bare CR. Windows CRLF / old-Mac CR / UTF-8 BOM
# must be normalized before parsing or every multi-line cell fails.
normalize_source <- function(code) {
  if (is.null(code)) return("")
  text <- paste(as.character(code), collapse = "\n")
  # Strip UTF-8 BOM (U+FEFF) if present.
  if (nzchar(text) && identical(substr(text, 1L, 1L), "\ufeff")) {
    text <- substr(text, 2L, nchar(text, type = "chars"))
  }
  text <- gsub("\r\n", "\n", text, fixed = TRUE)
  text <- gsub("\r", "\n", text, fixed = TRUE)
  text
}

# Soft-open a PNG device for base plot() / ggplot print / lattice / etc.
# Returns the temp file path on success, or NULL when graphics are unavailable.
#
# capabilities("cairo") is a build flag. On macOS without XQuartz, cairo PNG
# warns "failed to load cairo DLL" and returns without throwing, leaving the
# null device current. Treat that as a failed open so we fall back to the
# platform PNG device (quartz on Mac). Otherwise base plot() draws to the
# default pdf device (Rplots.pdf) and the Plot helper stays empty.
native_plot_device_open <- function() {
  cur <- tryCatch(as.integer(grDevices::dev.cur()), error = function(e) 1L)
  isTRUE(!is.na(cur) && cur > 1L)
}

try_open_png_device <- function(plot_file, cairo = FALSE) {
  err_msg <- NULL
  opened <- FALSE
  tryCatch(
    {
      if (isTRUE(cairo)) {
        grDevices::png(
          filename = plot_file,
          width = 720,
          height = 480,
          res = 96,
          type = "cairo",
          bg = "white"
        )
      } else {
        grDevices::png(
          filename = plot_file,
          width = 720,
          height = 480,
          res = 96,
          bg = "white"
        )
      }
      opened <- TRUE
    },
    error = function(e) {
      err_msg <<- conditionMessage(e)
    }
  )
  if (isTRUE(opened) && !native_plot_device_open()) {
    opened <- FALSE
    if (is.null(err_msg)) {
      err_msg <- if (isTRUE(cairo)) {
        "cairo PNG device did not open"
      } else {
        "PNG device did not open"
      }
    }
  }
  list(opened = opened, error = err_msg)
}

open_native_plot_device <- function() {
  if (!isTRUE(capabilities("png"))) {
    append_log("Native plot capture unavailable: R was built without PNG support.")
    return(NULL)
  }

  plot_file <- tempfile(fileext = ".png")
  opened <- FALSE
  err_msg <- NULL

  if (isTRUE(capabilities("cairo"))) {
    cairo_try <- try_open_png_device(plot_file, cairo = TRUE)
    opened <- isTRUE(cairo_try$opened)
    err_msg <- cairo_try$error
  }

  if (!opened) {
    fallback_try <- try_open_png_device(plot_file, cairo = FALSE)
    opened <- isTRUE(fallback_try$opened)
    if (!opened && !is.null(fallback_try$error)) {
      err_msg <- fallback_try$error
    }
  }

  if (!opened) {
    append_log(paste(
      "Native plot capture unavailable:",
      if (is.null(err_msg)) "could not open PNG device" else err_msg
    ))
    unlink(plot_file)
    return(NULL)
  }

  plot_file
}

mark_native_plotted <- function(...) {
  .cello_state$native_plotted <- TRUE
  invisible(NULL)
}

install_plot_hooks <- function() {
  list(
    plot.new = getHook("plot.new"),
    grid.newpage = getHook("grid.newpage")
  )
}

restore_plot_hooks <- function(previous) {
  setHook("plot.new", previous$plot.new, "replace")
  setHook("grid.newpage", previous$grid.newpage, "replace")
}

encode_native_plot <- function(plot_file) {
  if (is.null(plot_file) || !isTRUE(.cello_state$native_plotted)) {
    return(NULL)
  }
  if (!file.exists(plot_file)) return(NULL)
  info <- file.info(plot_file)
  if (is.na(info$size) || info$size < 32) return(NULL)

  raw <- tryCatch(
    readBin(plot_file, what = "raw", n = info$size),
    error = function(e) NULL
  )
  if (is.null(raw) || length(raw) == 0) return(NULL)

  b64 <- tryCatch(jsonlite::base64_enc(raw), error = function(e) NULL)
  if (is.null(b64) || !nzchar(b64)) return(NULL)
  # jsonlite wraps base64; newlines break data: URLs in the browser.
  b64 <- gsub("[\r\n[:space:]]", "", b64)

  list(
    title = "Plot",
    kind = "image",
    imageData = paste0("data:image/png;base64,", b64),
    labels = list(),
    values = list()
  )
}

# —— Completions (v1) ————————————————————————————————————————————————
# Prefer utils rcompgen for `$` / `::` / search-path symbols; soft-fallback
# to .GlobalEnv + attached package names when internals are unavailable.

extract_line_at_cursor <- function(code, cursor) {
  if (!nzchar(code)) {
    return(list(line = "", end = 0L, start = 0L))
  }
  cursor <- as.integer(cursor)
  if (is.na(cursor) || cursor < 0L) cursor <- 0L
  n <- nchar(code, type = "chars")
  if (cursor > n) cursor <- n

  before <- substr(code, 1L, cursor)
  after <- if (cursor < n) substr(code, cursor + 1L, n) else ""

  line_start <- gregexpr("\n", before, fixed = TRUE)[[1]]
  if (identical(line_start[[1]], -1L)) {
    start <- 0L
  } else {
    start <- max(line_start)
  }
  line_before <- if (start == 0L) before else substr(before, start + 1L, cursor)

  line_end_m <- regexpr("\n", after, fixed = TRUE)[[1]]
  line_after <- if (identical(line_end_m, -1L)) after else substr(after, 1L, line_end_m - 1L)

  list(
    line = paste0(line_before, line_after),
    end = nchar(line_before, type = "chars"),
    start = start
  )
}

guess_prefix <- function(line, end) {
  before <- substr(line, 1L, end)
  m <- regexpr("([A-Za-z.][A-Za-z0-9._]*|)$", before, perl = TRUE)
  if (identical(m[[1]], -1L)) return("")
  substr(before, m[[1]], end)
}

attached_names <- function(prefix = "") {
  names <- character(0)
  for (env_name in search()) {
    objs <- tryCatch(ls(env_name, all.names = FALSE), error = function(e) character(0))
    names <- c(names, objs)
  }
  names <- unique(c(user_names(), names))
  if (nzchar(prefix)) {
    names <- names[startsWith(names, prefix)]
  }
  sort(names)
}

member_names <- function(expr_text, prefix = "") {
  value <- tryCatch(
    eval(parse(text = expr_text), envir = .GlobalEnv, enclos = .GlobalEnv),
    error = function(e) NULL
  )
  if (is.null(value)) return(character(0))
  nms <- tryCatch({
    if (is.environment(value)) {
      ls(value, all.names = FALSE)
    } else if (is.data.frame(value) || is.list(value)) {
      names(value)
    } else if (is.atomic(value) && !is.null(names(value))) {
      names(value)
    } else {
      character(0)
    }
  }, error = function(e) character(0))
  if (is.null(nms)) nms <- character(0)
  nms <- as.character(nms)
  if (nzchar(prefix)) nms <- nms[startsWith(nms, prefix)]
  sort(unique(nms[nzchar(nms)]))
}

package_exports <- function(pkg, prefix = "", triple = FALSE) {
  if (!nzchar(pkg)) return(character(0))
  nms <- tryCatch({
    if (isTRUE(triple)) {
      ls(asNamespace(pkg), all.names = FALSE)
    } else {
      getNamespaceExports(pkg)
    }
  }, error = function(e) character(0))
  nms <- as.character(nms)
  if (nzchar(prefix)) nms <- nms[startsWith(nms, prefix)]
  sort(unique(nms[nzchar(nms)]))
}

classify_completion <- function(name) {
  if (!exists(name, envir = .GlobalEnv, inherits = TRUE)) {
    return("symbol")
  }
  value <- tryCatch(
    get(name, envir = .GlobalEnv, inherits = TRUE),
    error = function(e) NULL
  )
  if (is.null(value)) return("symbol")
  if (is.function(value)) return("function")
  if (is.data.frame(value) || is.list(value)) return("object")
  if (is.atomic(value) && length(value) > 1) return("array")
  "binding"
}

complete_manual <- function(line, end) {
  before <- substr(line, 1L, end)

  # pkg:::name or pkg::name
  m_ns <- regexec(
    "([A-Za-z.][A-Za-z0-9.]*)(::{1,3})([A-Za-z.][A-Za-z0-9._]*)?$",
    before,
    perl = TRUE
  )[[1]]
  if (!identical(m_ns[[1]], -1L)) {
    pkg <- substr(before, m_ns[[2]], m_ns[[2]] + attr(m_ns, "match.length")[[2]] - 1L)
    op <- substr(before, m_ns[[3]], m_ns[[3]] + attr(m_ns, "match.length")[[3]] - 1L)
    token_len <- attr(m_ns, "match.length")[[4]]
    token <- if (is.na(token_len) || token_len <= 0L) {
      ""
    } else {
      substr(before, m_ns[[4]], m_ns[[4]] + token_len - 1L)
    }
    items <- package_exports(pkg, token, triple = identical(op, ":::"))
    return(list(prefix = token, items = items, kind = "namespace"))
  }

  # obj$member
  m_dollar <- regexec(
    "([A-Za-z.][A-Za-z0-9._]*)\\$([A-Za-z.][A-Za-z0-9._]*)?$",
    before,
    perl = TRUE
  )[[1]]
  if (!identical(m_dollar[[1]], -1L)) {
    obj <- substr(
      before,
      m_dollar[[2]],
      m_dollar[[2]] + attr(m_dollar, "match.length")[[2]] - 1L
    )
    token_len <- attr(m_dollar, "match.length")[[3]]
    token <- if (is.na(token_len) || token_len <= 0L) {
      ""
    } else {
      substr(before, m_dollar[[3]], m_dollar[[3]] + token_len - 1L)
    }
    items <- member_names(obj, token)
    return(list(prefix = token, items = items, kind = "member"))
  }

  token <- guess_prefix(line, end)
  items <- attached_names(token)
  list(prefix = token, items = items, kind = "symbol")
}

complete_rcompgen <- function(line, end) {
  ns <- asNamespace("utils")
  assign_line <- get(".assignLinebuffer", envir = ns)
  assign_end <- get(".assignEnd", envir = ns)
  guess <- get(".guessTokenFromLine", envir = ns)
  complete_tok <- get(".completeToken", envir = ns)
  retrieve <- get(".retrieveCompletions", envir = ns)
  comp_env <- get(".CompletionEnv", envir = ns)

  assign_line(line)
  assign_end(as.integer(end))
  guess()
  complete_tok()
  comps <- retrieve()
  token <- tryCatch(comp_env$token, error = function(e) "")
  if (is.null(token) || length(token) == 0L || is.na(token[[1]])) token <- ""
  else token <- as.character(token[[1]])
  list(prefix = token, items = as.character(comps), kind = "rcompgen")
}

run_complete <- function(req) {
  code <- normalize_source(if (is.null(req$code)) "" else req$code)
  cursor <- if (is.null(req$cursor)) {
    nchar(code, type = "chars")
  } else {
    as.integer(req$cursor)
  }
  if (length(cursor) != 1L || is.na(cursor)) {
    cursor <- nchar(code, type = "chars")
  }

  loc <- extract_line_at_cursor(code, cursor)
  result <- tryCatch(
    complete_rcompgen(loc$line, loc$end),
    error = function(e) NULL
  )
  if (is.null(result)) {
    result <- complete_manual(loc$line, loc$end)
  } else if (length(result$items) == 0L) {
    # rcompgen sometimes returns empty for GlobalEnv-only prefixes; merge manual.
    manual <- complete_manual(loc$line, loc$end)
    if (length(manual$items)) {
      result$items <- unique(c(result$items, manual$items))
      if (!nzchar(result$prefix)) result$prefix <- manual$prefix
    }
  }

  # Cap payload — editor only shows a short list.
  items <- unique(as.character(result$items))
  items <- items[nzchar(items)]
  if (length(items) > 80L) items <- items[seq_len(80L)]

  prefix <- if (is.null(result$prefix)) "" else as.character(result$prefix)[[1]]
  list(
    type = "completions",
    id = req$id,
    prefix = prefix,
    items = lapply(items, function(label) {
      list(label = label, kind = classify_completion(label))
    }),
    error = NULL
  )
}

run_eval <- function(req) {
  clear_artifacts()
  cell_id <- if (is.null(req$cellId)) "" else as.character(req$cellId)
  code <- normalize_source(if (is.null(req$code)) "" else req$code)

  err <- NULL
  interrupted <- FALSE
  output_lines <- character(0)
  plot_file <- NULL
  previous_hooks <- NULL
  before_tabular <- snapshot_tabular_env()

  tryCatch(
    {
      plot_file <- open_native_plot_device()
      if (!is.null(plot_file)) {
        previous_hooks <- install_plot_hooks()
        setHook("plot.new", mark_native_plotted, "append")
        setHook("grid.newpage", mark_native_plotted, "append")
      }

      output_lines <- capture.output(
        {
          withCallingHandlers(
            {
              expr <- parse(text = code, encoding = "UTF-8")
              result <- withVisible(eval(expr, envir = .GlobalEnv, enclos = .GlobalEnv))
              if (isTRUE(result$visible)) {
                # Keep off .GlobalEnv — <<- would leak a user binding.
                .cello_state$last_visible <- result$value
                print(result$value)
              }
            },
            message = function(m) {
              append_log(conditionMessage(m))
              invokeRestart("muffleMessage")
            },
            warning = function(w) {
              append_log(paste("warning:", conditionMessage(w)))
              invokeRestart("muffleWarning")
            }
          )
        },
        type = "output"
      )
    },
    interrupt = function(i) {
      interrupted <<- TRUE
      append_log("Interrupted")
    },
    error = function(e) {
      err <<- conditionMessage(e)
    }
  )

  # Close the capture device before restoring hooks / reading the PNG.
  if (!is.null(plot_file)) {
    while (grDevices::dev.cur() > 1L) {
      try(grDevices::dev.off(), silent = TRUE)
    }
  }
  if (!is.null(previous_hooks)) {
    restore_plot_hooks(previous_hooks)
  }

  if (length(output_lines)) {
    .cello_state$logs <- c(.cello_state$logs, output_lines)
  }

  # Explicit cello.plot() wins; otherwise surface native graphics as an image.
  if (is.null(.cello_state$plot)) {
    native <- encode_native_plot(plot_file)
    if (!is.null(native)) {
      .cello_state$plot <- native
    }
  }
  if (!is.null(plot_file)) {
    unlink(plot_file)
  }

  # Explicit cello.table() wins; otherwise auto-capture data.frame / tibble / matrix.
  if (is.null(.cello_state$table) && is.null(err)) {
    tryCatch(
      capture_native_table(code, .cello_state$last_visible, before_tabular),
      error = function(e) invisible(FALSE)
    )
  }

  plot <- .cello_state$plot
  if (!is.null(plot)) {
    plot$cellId <- cell_id
  }
  table <- .cello_state$table
  if (!is.null(table)) {
    table$cellId <- cell_id
  }

  list(
    type = "result",
    id = req$id,
    logs = as.list(.cello_state$logs),
    plot = plot,
    table = table,
    env = snapshot_env(),
    error = err,
    interrupted = interrupted
  )
}

.WORKER_NAMES <- ls(envir = .GlobalEnv, all.names = TRUE)

emit(list(
  type = "ready",
  language = "r",
  version = paste(R.version$major, R.version$minor, sep = ".")
))

local({
  # Explicit UTF-8 so Windows system code pages don't reinterpret NDJSON bytes.
  stdin_con <- tryCatch(
    file("stdin", open = "r", blocking = TRUE, encoding = "UTF-8"),
    error = function(e) file("stdin", open = "r", blocking = TRUE)
  )
  on.exit(try(close(stdin_con), silent = TRUE), add = TRUE)

  repeat {
    # A late SIGINT (eval already finished) must not unwind the request loop.
    line <- tryCatch(
      readLines(stdin_con, n = 1L, warn = FALSE, encoding = "UTF-8"),
      interrupt = function(i) NA_character_
    )
    if (length(line) == 1L && is.na(line)) next
    if (length(line) == 0L) break
    # Defend against BOM on the first protocol line (some Windows pipes).
    if (identical(substr(line, 1L, 1L), "\ufeff")) {
      line <- substr(line, 2L, nchar(line, type = "chars"))
    }
    if (!nzchar(line)) next

    req <- tryCatch(fromJSON(line, simplifyVector = FALSE), error = function(e) NULL)
    if (is.null(req) || is.null(req$op)) {
      emit(list(
        type = "result",
        id = NULL,
        error = "invalid request",
        logs = list(),
        plot = NULL,
        table = NULL,
        env = list()
      ))
      next
    }

    if (identical(req$op, "ping")) {
      emit(list(type = "pong", id = req$id))
      next
    }

    # Lightweight working-directory change for Open folder (structure B).
    # Must NOT go through run_eval — that opens a PNG device and has hung
    # Rscript on Windows (STATUS_APPLICATION_HANG / exit 3489660927).
    if (identical(req$op, "cwd")) {
      target <- if (is.null(req$path) || !nzchar(as.character(req$path)[1])) {
        NULL
      } else {
        as.character(req$path)[1]
      }
      err <- NULL
      if (!is.null(target)) {
        tryCatch(
          {
            setwd(target)
            .cello_state$has_project_cwd <- TRUE
          },
          error = function(e) {
            err <<- conditionMessage(e)
          }
        )
      } else {
        .cello_state$has_project_cwd <- FALSE
      }
      cwd_now <- tryCatch(
        normalizePath(getwd(), winslash = "/", mustWork = FALSE),
        error = function(e) getwd()
      )
      emit(list(
        type = "result",
        id = req$id,
        logs = list(),
        plot = NULL,
        table = NULL,
        env = list(),
        error = err,
        cwd = cwd_now
      ))
      next
    }

    if (identical(req$op, "reset")) {
      reset_kernel()
      emit(list(
        type = "result",
        id = req$id,
        logs = list("Kernel cleared."),
        plot = NULL,
        table = NULL,
        env = list(),
        error = NULL
      ))
      next
    }

    if (identical(req$op, "eval")) {
      result <- tryCatch(
        run_eval(req),
        interrupt = function(i) {
          list(
            type = "result",
            id = req$id,
            logs = as.list(.cello_state$logs),
            plot = .cello_state$plot,
            table = .cello_state$table,
            env = snapshot_env(),
            error = NULL,
            interrupted = TRUE
          )
        },
        error = function(e) {
          list(
            type = "result",
            id = req$id,
            logs = as.list(.cello_state$logs),
            plot = .cello_state$plot,
            table = .cello_state$table,
            env = snapshot_env(),
            error = conditionMessage(e)
          )
        }
      )
      emit(result)
      next
    }

    if (identical(req$op, "complete")) {
      result <- tryCatch(
        run_complete(req),
        error = function(e) {
          list(
            type = "completions",
            id = req$id,
            prefix = "",
            items = list(),
            error = conditionMessage(e)
          )
        }
      )
      emit(result)
      next
    }

    emit(list(
      type = "result",
      id = req$id,
      error = paste("unknown op:", req$op),
      logs = list(),
      plot = NULL,
      table = NULL,
      env = list()
    ))
  }
})
