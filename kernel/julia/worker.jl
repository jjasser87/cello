#!/usr/bin/env julia
# Cello Julia kernel worker — NDJSON over stdin/stdout.
#
# Stdlib-only boot (no package install). Structured `cello.plot` / `cello.table`
# always work. DataFrames.jl / Plots.jl PNG capture are deferred (soft-absent).
#
# Emit an immediate boot heartbeat before defining the rest of the worker so the
# host can use an idle-based ready deadline (important on slow Windows cold
# starts once we no longer run under --compile=min for the whole process).
println("{\"type\":\"boot\",\"phase\":\"start\"}")
flush(stdout)

const CELLO_MAX_TABLE_ROWS = 250
const CELLO_ENV_VECTOR_MAX = 40
const CELLO_ENV_LIST_MAX = 30
const CELLO_ENV_TABLE_ROWS = 20
const CELLO_ENV_TABLE_COLS = 12
const CELLO_ENV_STRING_MAX = 2000
const CELLO_ENV_SCALAR_MAX = 500

# ---------------------------------------------------------------------------
# Minimal JSON codec (stdlib-only — avoids first-boot Pkg.add latency)
# ---------------------------------------------------------------------------

function json_escape(s::AbstractString)
    buf = IOBuffer()
    for c in s
        if c == '"'
            print(buf, "\\\"")
        elseif c == '\\'
            print(buf, "\\\\")
        elseif c == '\b'
            print(buf, "\\b")
        elseif c == '\f'
            print(buf, "\\f")
        elseif c == '\n'
            print(buf, "\\n")
        elseif c == '\r'
            print(buf, "\\r")
        elseif c == '\t'
            print(buf, "\\t")
        elseif UInt32(c) < 0x20
            print(buf, "\\u", string(UInt32(c); base=16, pad=4))
        else
            print(buf, c)
        end
    end
    return String(take!(buf))
end

function json_encode(value)::String
    if value === nothing
        return "null"
    elseif value isa Bool
        return value ? "true" : "false"
    elseif value isa Integer
        return string(value)
    elseif value isa AbstractFloat
        if isnan(value) || isinf(value)
            return "null"
        end
        return string(value)
    elseif value isa AbstractString
        return "\"" * json_escape(value) * "\""
    elseif value isa AbstractVector || value isa Tuple
        parts = String[json_encode(v) for v in value]
        return "[" * join(parts, ",") * "]"
    elseif value isa AbstractDict
        parts = String[]
        for (k, v) in value
            push!(parts, "\"" * json_escape(string(k)) * "\":" * json_encode(v))
        end
        return "{" * join(parts, ",") * "}"
    else
        return "\"" * json_escape(string(value)) * "\""
    end
end

mutable struct JsonParser
    s::String
    i::Int
end

function peek(p::JsonParser)
    p.i <= ncodeunits(p.s) ? p.s[p.i] : '\0'
end

function advance!(p::JsonParser)
    c = peek(p)
    if c != '\0'
        p.i = nextind(p.s, p.i)
    end
    return c
end

function skip_ws!(p::JsonParser)
    while true
        c = peek(p)
        if c == ' ' || c == '\t' || c == '\n' || c == '\r'
            advance!(p)
        else
            break
        end
    end
end

function parse_string!(p::JsonParser)
    advance!(p) # "
    buf = IOBuffer()
    while true
        c = peek(p)
        if c == '\0'
            error("unterminated string")
        elseif c == '"'
            advance!(p)
            break
        elseif c == '\\'
            advance!(p)
            e = advance!(p)
            if e == '"' || e == '\\' || e == '/'
                print(buf, e)
            elseif e == 'b'
                print(buf, '\b')
            elseif e == 'f'
                print(buf, '\f')
            elseif e == 'n'
                print(buf, '\n')
            elseif e == 'r'
                print(buf, '\r')
            elseif e == 't'
                print(buf, '\t')
            elseif e == 'u'
                hex = String([advance!(p), advance!(p), advance!(p), advance!(p)])
                print(buf, Char(parse(UInt32, hex; base=16)))
            else
                print(buf, e)
            end
        else
            print(buf, advance!(p))
        end
    end
    return String(take!(buf))
end

function parse_number!(p::JsonParser)
    start = p.i
    if peek(p) == '-'
        advance!(p)
    end
    while isdigit(peek(p))
        advance!(p)
    end
    if peek(p) == '.'
        advance!(p)
        while isdigit(peek(p))
            advance!(p)
        end
    end
    if peek(p) == 'e' || peek(p) == 'E'
        advance!(p)
        if peek(p) == '+' || peek(p) == '-'
            advance!(p)
        end
        while isdigit(peek(p))
            advance!(p)
        end
    end
    text = p.s[start:prevind(p.s, p.i)]
    if occursin('.', text) || occursin('e', text) || occursin('E', text)
        return parse(Float64, text)
    end
    return parse(Int, text)
end

function parse_value!(p::JsonParser)
    skip_ws!(p)
    c = peek(p)
    if c == '"'
        return parse_string!(p)
    elseif c == '{'
        return parse_object!(p)
    elseif c == '['
        return parse_array!(p)
    elseif c == 't'
        for ch in "true"
            advance!(p) == ch || error("invalid true")
        end
        return true
    elseif c == 'f'
        for ch in "false"
            advance!(p) == ch || error("invalid false")
        end
        return false
    elseif c == 'n'
        for ch in "null"
            advance!(p) == ch || error("invalid null")
        end
        return nothing
    elseif c == '-' || isdigit(c)
        return parse_number!(p)
    else
        error("unexpected character in JSON: $(repr(c))")
    end
end

function parse_object!(p::JsonParser)
    advance!(p) # {
    obj = Dict{String,Any}()
    skip_ws!(p)
    if peek(p) == '}'
        advance!(p)
        return obj
    end
    while true
        skip_ws!(p)
        key = parse_string!(p)
        skip_ws!(p)
        advance!(p) == ':' || error("expected :")
        obj[key] = parse_value!(p)
        skip_ws!(p)
        c = peek(p)
        if c == '}'
            advance!(p)
            break
        elseif c == ','
            advance!(p)
            continue
        else
            error("expected , or }")
        end
    end
    return obj
end

function parse_array!(p::JsonParser)
    advance!(p) # [
    arr = Any[]
    skip_ws!(p)
    if peek(p) == ']'
        advance!(p)
        return arr
    end
    while true
        push!(arr, parse_value!(p))
        skip_ws!(p)
        c = peek(p)
        if c == ']'
            advance!(p)
            break
        elseif c == ','
            advance!(p)
            continue
        else
            error("expected , or ]")
        end
    end
    return arr
end

function json_decode(text::AbstractString)
    p = JsonParser(String(text), firstindex(text))
    value = parse_value!(p)
    skip_ws!(p)
    peek(p) == '\0' || error("trailing junk in JSON")
    return value
end

# ---------------------------------------------------------------------------
# Worker state
# ---------------------------------------------------------------------------

const STATE = Dict{String,Any}(
    "logs" => String[],
    "plot" => nothing,
    "table" => nothing,
    "last_visible" => nothing,
    "has_project_cwd" => false,
)

const USER_MOD = Ref{Module}(Module(:CelloUser))

function emit(obj::AbstractDict)
    print(stdout, json_encode(obj))
    print(stdout, '\n')
    flush(stdout)
end

function emit_fatal(message::AbstractString)
    emit(Dict("type" => "fatal", "error" => String(message)))
    exit(2)
end

function clear_artifacts!()
    STATE["logs"] = String[]
    STATE["plot"] = nothing
    STATE["table"] = nothing
    STATE["last_visible"] = nothing
end

function append_log!(parts...)
    bits = String[]
    for part in parts
        if part === nothing
            push!(bits, "nothing")
        elseif part isa AbstractString || part isa Number || part isa Bool
            push!(bits, string(part))
        else
            push!(bits, sprint(show, MIME("text/plain"), part))
        end
    end
    push!(STATE["logs"]::Vector{String}, join(bits, " "))
end

function is_finite_number(value)::Bool
    try
        n = Float64(value)
        return isfinite(n)
    catch
        return false
    end
end

const PLOT_KINDS = Set(["bar", "line", "scatter", "hist", "density", "box", "violin", "heatmap"])

function as_num_list(values)
    values === nothing && return Float64[]
    return Float64[is_finite_number(v) ? Float64(v) : 0.0 for v in collect(values)]
end

function as_str_list(values)
    values === nothing && return String[]
    return String[string(x) for x in collect(values)]
end

function parse_series(series)
    series === nothing && return nothing
    items = series isa AbstractDict ? Any[series] : collect(series)
    out = Dict{String,Any}[]
    for item in items
        item isa AbstractDict || continue
        row = Dict{String,Any}()
        name = get(item, "name", get(item, :name, nothing))
        color = get(item, "color", get(item, :color, nothing))
        if name !== nothing && !isempty(strip(string(name)))
            row["name"] = string(name)
        end
        if color !== nothing && !isempty(strip(string(color)))
            row["color"] = string(color)
        end
        labs = get(item, "labels", get(item, :labels, nothing))
        vals = get(item, "values", get(item, :values, nothing))
        xs = get(item, "x", get(item, :x, nothing))
        ys = get(item, "y", get(item, :y, nothing))
        labs !== nothing && (row["labels"] = as_str_list(labs))
        vals !== nothing && (row["values"] = as_num_list(vals))
        xs !== nothing && (row["x"] = as_num_list(xs))
        ys !== nothing && (row["y"] = as_num_list(ys))
        push!(out, row)
    end
    return isempty(out) ? nothing : out
end

function parse_groups(groups)
    groups === nothing && return nothing
    items = groups isa AbstractDict ? Any[groups] : collect(groups)
    out = Dict{String,Any}[]
    for (i, item) in enumerate(items)
        item isa AbstractDict || continue
        vals = get(item, "values", get(item, :values, nothing))
        vals === nothing && continue
        name = get(item, "name", get(item, :name, nothing))
        label = name !== nothing && !isempty(strip(string(name))) ? string(name) : "Group $i"
        push!(out, Dict{String,Any}("name" => label, "values" => as_num_list(vals)))
    end
    return isempty(out) ? nothing : out
end

function parse_matrix(matrix)
    matrix === nothing && return nothing
    rows = collect(matrix)
    return [as_num_list(row) for row in rows]
end

function parse_facets(facets)
    facets === nothing && return nothing
    out = Dict{String,Any}[]
    for item in collect(facets)
        item isa AbstractDict || continue
        row = Dict{String,Any}(
            "labels" => as_str_list(get(item, "labels", get(item, :labels, nothing))),
            "values" => as_num_list(get(item, "values", get(item, :values, nothing))),
        )
        title = get(item, "title", get(item, :title, nothing))
        if title !== nothing && !isempty(strip(string(title)))
            row["title"] = string(title)
        end
        xs = get(item, "x", get(item, :x, nothing))
        ys = get(item, "y", get(item, :y, nothing))
        xs !== nothing && (row["x"] = as_num_list(xs))
        ys !== nothing && (row["y"] = as_num_list(ys))
        groups = parse_groups(get(item, "groups", get(item, :groups, nothing)))
        groups !== nothing && (row["groups"] = groups)
        matrix = parse_matrix(get(item, "matrix", get(item, :matrix, nothing)))
        matrix !== nothing && (row["matrix"] = matrix)
        xl = get(item, "xLabels", get(item, :xLabels, nothing))
        yl = get(item, "yLabels", get(item, :yLabels, nothing))
        xl !== nothing && (row["xLabels"] = as_str_list(xl))
        yl !== nothing && (row["yLabels"] = as_str_list(yl))
        push!(out, row)
    end
    return isempty(out) ? nothing : out
end

function set_plot!(; title::AbstractString="Plot", kind::AbstractString="bar",
                    labels=nothing, values=nothing, x=nothing, y=nothing,
                    series=nothing, groups=nothing, matrix=nothing,
                    xLabels=nothing, yLabels=nothing, xLabel=nothing, yLabel=nothing,
                    colors=nothing, theme=nothing, legend=nothing, bins=nothing,
                    facets=nothing, image_data=nothing)
    if image_data !== nothing
        plot = Dict{String,Any}(
            "title" => String(title),
            "kind" => "image",
            "labels" => String[],
            "values" => Float64[],
            "imageData" => String(image_data),
        )
        STATE["plot"] = plot
        return plot
    end

    kind_chr = kind in PLOT_KINDS ? String(kind) : (kind == "line" ? "line" : "bar")
    labs = as_str_list(labels)
    vals = as_num_list(values)
    if !isempty(labs) && !isempty(vals) && length(labs) != length(vals)
        error("cello.plot() labels and values must be the same length")
    end
    xs = x === nothing ? nothing : as_num_list(x)
    ys = y === nothing ? nothing : as_num_list(y)
    if xs !== nothing && ys !== nothing && length(xs) != length(ys)
        error("cello.plot() x and y must be the same length")
    end

    series_list = parse_series(series)
    groups_list = parse_groups(groups)
    matrix_list = parse_matrix(matrix)
    facets_list = parse_facets(facets)

    has_label_values = !isempty(labs) && length(labs) == length(vals)
    has_values = !isempty(vals)
    has_xy = xs !== nothing && ys !== nothing && !isempty(xs)
    has_series = series_list !== nothing
    has_groups = groups_list !== nothing
    has_matrix = matrix_list !== nothing
    has_facets = facets_list !== nothing

    ok = if kind_chr in ("bar", "line")
        has_label_values || has_series || has_facets
    elseif kind_chr == "scatter"
        has_xy || has_series || has_facets
    elseif kind_chr in ("hist", "density")
        has_values || has_series || has_facets
    elseif kind_chr in ("box", "violin")
        has_groups || has_facets
    elseif kind_chr == "heatmap"
        has_matrix || has_facets
    else
        false
    end
    ok || error("cello.plot() missing data for kind=\"$kind_chr\"")

    plot = Dict{String,Any}(
        "title" => isempty(title) ? "Plot" : String(title),
        "kind" => kind_chr,
        "labels" => labs,
        "values" => vals,
    )
    if has_xy
        plot["x"] = xs
        plot["y"] = ys
    end
    series_list !== nothing && (plot["series"] = series_list)
    groups_list !== nothing && (plot["groups"] = groups_list)
    matrix_list !== nothing && (plot["matrix"] = matrix_list)
    xLabels !== nothing && (plot["xLabels"] = as_str_list(xLabels))
    yLabels !== nothing && (plot["yLabels"] = as_str_list(yLabels))
    xLabel !== nothing && !isempty(strip(string(xLabel))) && (plot["xLabel"] = string(xLabel))
    yLabel !== nothing && !isempty(strip(string(yLabel))) && (plot["yLabel"] = string(yLabel))
    colors !== nothing && (plot["colors"] = as_str_list(colors))
    theme !== nothing && !isempty(strip(string(theme))) && (plot["theme"] = string(theme))
    legend !== nothing && (plot["legend"] = Bool(legend))
    if bins !== nothing && is_finite_number(bins) && Float64(bins) > 0
        plot["bins"] = Int(floor(Float64(bins)))
    end
    facets_list !== nothing && (plot["facets"] = facets_list)

    STATE["plot"] = plot
    return plot
end

function scalarize(value)
    if value === nothing
        return nothing
    elseif value isa Bool || value isa AbstractString
        return value
    elseif value isa Integer
        return Int(value)
    elseif value isa AbstractFloat
        return isnan(value) || isinf(value) ? nothing : Float64(value)
    elseif value isa Symbol
        return string(value)
    else
        return string(value)
    end
end

function normalize_rows(input_value; max_rows::Union{Int,Nothing}=CELLO_MAX_TABLE_ROWS)
    if input_value === nothing
        return Dict("columns" => String[], "rows" => Any[])
    end

    # Vector of Dict / NamedTuple
    if input_value isa AbstractVector && !isempty(input_value)
        first = input_value[1]
        if first isa AbstractDict
            columns = String[]
            seen = Set{String}()
            for item in input_value
                if item isa AbstractDict
                    for key in keys(item)
                        name = string(key)
                        if !(name in seen)
                            push!(seen, name)
                            push!(columns, name)
                        end
                    end
                end
            end
            take = max_rows === nothing ? length(input_value) : min(length(input_value), max_rows)
            rows = Any[]
            for item in input_value[1:take]
                row = Dict{String,Any}()
                for col in columns
                    row[col] = item isa AbstractDict ? scalarize(get(item, col, get(item, Symbol(col), nothing))) : nothing
                end
                push!(rows, row)
            end
            return Dict("columns" => columns, "rows" => rows)
        elseif first isa NamedTuple
            columns = String[string(k) for k in keys(first)]
            take = max_rows === nothing ? length(input_value) : min(length(input_value), max_rows)
            rows = Any[]
            for item in input_value[1:take]
                row = Dict{String,Any}()
                for col in columns
                    row[col] = scalarize(getfield(item, Symbol(col)))
                end
                push!(rows, row)
            end
            return Dict("columns" => columns, "rows" => rows)
        end
    end

    if input_value isa AbstractVector || input_value isa Tuple
        all_vals = collect(input_value)
        vals = max_rows === nothing ? all_vals : all_vals[1:min(end, max_rows)]
        return Dict(
            "columns" => String["value"],
            "rows" => [Dict{String,Any}("value" => scalarize(v)) for v in vals],
        )
    end

    if input_value isa AbstractDict
        columns = String["key", "value"]
        keys_list = collect(keys(input_value))
        take = max_rows === nothing ? length(keys_list) : min(length(keys_list), max_rows)
        rows = Any[]
        for key in keys_list[1:take]
            push!(rows, Dict{String,Any}("key" => string(key), "value" => scalarize(input_value[key])))
        end
        return Dict("columns" => columns, "rows" => rows)
    end

    return Dict("columns" => String[], "rows" => Any[])
end

function set_table_artifact!(rows, name::AbstractString="data")
    table_name = isempty(strip(String(name))) ? "data" : String(strip(String(name)))
    normalized = normalize_rows(rows)
    table = Dict{String,Any}(
        "name" => table_name,
        "columns" => normalized["columns"],
        "rows" => normalized["rows"],
    )
    STATE["table"] = table
    return table
end

function is_tabular(value)::Bool
    value === nothing && return false
    if value isa AbstractVector && !isempty(value)
        first = value[1]
        return first isa AbstractDict || first isa NamedTuple
    end
    return false
end

function tabular_fingerprint(value)
    if value isa AbstractVector && !isempty(value) && value[1] isa AbstractDict
        cols = Set{String}()
        for row in value[1:min(end, 50)]
            if row isa AbstractDict
                for k in keys(row)
                    push!(cols, string(k))
                end
            end
        end
        return Dict("nrow" => length(value), "ncol" => length(cols), "class" => "Vector{Dict}")
    elseif value isa AbstractVector && !isempty(value) && value[1] isa NamedTuple
        return Dict(
            "nrow" => length(value),
            "ncol" => length(keys(value[1])),
            "class" => "Vector{NamedTuple}",
        )
    end
    return Dict("nrow" => 0, "ncol" => 0, "class" => string(typeof(value)))
end

# cello / console API objects (property-style like Python)
struct CelloAPI end
struct ConsoleAPI end

function Base.getproperty(::CelloAPI, name::Symbol)
    if name === :plot
        return _cello_plot
    elseif name === :table
        return _cello_table
    elseif name === :export || name === :register
        return _cello_export
    elseif name === :load || name === :import
        return _cello_load
    else
        error("Unknown cello.$(name)")
    end
end

function Base.propertynames(::CelloAPI; private::Bool=false)
    return (:plot, :table, :export, :register, :load, :import)
end

function Base.getproperty(::ConsoleAPI, name::Symbol)
    if name === :log
        return (args...) -> append_log!(args...)
    elseif name === :warn
        return (args...) -> append_log!("warn:", args...)
    elseif name === :error
        return (args...) -> append_log!("error:", args...)
    else
        error("Unknown console.$(name)")
    end
end

function Base.propertynames(::ConsoleAPI; private::Bool=false)
    return (:log, :warn, :error)
end

function _cello_plot(spec=nothing; title=nothing, kind=nothing, labels=nothing, values=nothing,
                      x=nothing, y=nothing, series=nothing, groups=nothing, matrix=nothing,
                      xLabels=nothing, yLabels=nothing, xLabel=nothing, yLabel=nothing,
                      colors=nothing, theme=nothing, legend=nothing, bins=nothing, facets=nothing)
    local_title = title
    local_kind = kind
    local_labels = labels
    local_values = values
    local_x = x
    local_y = y
    local_series = series
    local_groups = groups
    local_matrix = matrix
    local_xLabels = xLabels
    local_yLabels = yLabels
    local_xLabel = xLabel
    local_yLabel = yLabel
    local_colors = colors
    local_theme = theme
    local_legend = legend
    local_bins = bins
    local_facets = facets
    if spec isa AbstractDict
        pick(key::String, sym::Symbol, cur) = cur !== nothing ? cur : get(spec, key, get(spec, sym, nothing))
        local_title = pick("title", :title, local_title)
        local_kind = pick("kind", :kind, local_kind)
        local_labels = pick("labels", :labels, local_labels)
        local_values = pick("values", :values, local_values)
        local_x = pick("x", :x, local_x)
        local_y = pick("y", :y, local_y)
        local_series = pick("series", :series, local_series)
        local_groups = pick("groups", :groups, local_groups)
        local_matrix = pick("matrix", :matrix, local_matrix)
        local_xLabels = pick("xLabels", :xLabels, local_xLabels)
        local_yLabels = pick("yLabels", :yLabels, local_yLabels)
        local_xLabel = pick("xLabel", :xLabel, local_xLabel)
        local_yLabel = pick("yLabel", :yLabel, local_yLabel)
        local_colors = pick("colors", :colors, local_colors)
        local_theme = pick("theme", :theme, local_theme)
        local_legend = pick("legend", :legend, local_legend)
        local_bins = pick("bins", :bins, local_bins)
        local_facets = pick("facets", :facets, local_facets)
    elseif spec !== nothing
        error("cello.plot() expects a Dict plot spec")
    end
    return set_plot!(
        title = local_title === nothing ? "Plot" : string(local_title),
        kind = local_kind === nothing ? "bar" : string(local_kind),
        labels = local_labels,
        values = local_values,
        x = local_x,
        y = local_y,
        series = local_series,
        groups = local_groups,
        matrix = local_matrix,
        xLabels = local_xLabels,
        yLabels = local_yLabels,
        xLabel = local_xLabel,
        yLabel = local_yLabel,
        colors = local_colors,
        theme = local_theme,
        legend = local_legend,
        bins = local_bins,
        facets = local_facets,
    )
end

function bind_user!(name::Symbol, value)
    Core.eval(USER_MOD[], Expr(:(=), name, QuoteNode(value)))
    return value
end

function _cello_table(rows, name::AbstractString="data")
    table_name = isempty(strip(String(name))) ? "data" : String(strip(String(name)))
    # Bind into user module for Env continuity.
    try
        bind_user!(Symbol(table_name), rows)
    catch
    end
    return set_table_artifact!(rows, table_name)
end

const BRIDGE_FORMAT = "cello-bridge"
const BRIDGE_VERSION = 1
const BRIDGE_DIR = joinpath(".cello", "bridge")

function sanitize_bridge_name(name)::String
    raw = strip(String(name))
    isempty(raw) && error("cello.export/load requires a non-empty name")
    safe = replace(raw, r"[^A-Za-z0-9._-]+" => "_")
    safe = replace(safe, r"^\.+" => "")
    isempty(safe) && error("Invalid bridge name: $(raw)")
    return String(first(safe, min(length(safe), 64)))
end

function bridge_dir_path()::String
    if get(STATE, "has_project_cwd", false) != true
        fallback = strip(get(ENV, "CELLO_BRIDGE_FALLBACK_DIR", ""))
        !isempty(fallback) && return fallback
    end
    return BRIDGE_DIR
end

function bridge_file_path(name)::String
    return joinpath(bridge_dir_path(), "$(sanitize_bridge_name(name)).json")
end

function rows_to_native(columns, rows)
    cols = String[string(c) for c in columns]
    out = Any[]
    for item in rows
        src = item isa AbstractDict ? item : Dict{String,Any}()
        row = Dict{String,Any}()
        for col in cols
            row[col] = haskey(src, col) ? src[col] : (haskey(src, Symbol(col)) ? src[Symbol(col)] : nothing)
        end
        push!(out, row)
    end
    return out
end

function _cello_export(rows, name::AbstractString="data")
    table_name = isempty(strip(String(name))) ? "data" : String(strip(String(name)))
    safe_name = sanitize_bridge_name(table_name)
    try
        bind_user!(Symbol(safe_name), rows)
    catch
    end
    table = set_table_artifact!(rows, safe_name)
    # Full-fidelity bridge export — never silently truncate at the Data preview cap.
    full = normalize_rows(rows; max_rows=nothing)
    doc = Dict{String,Any}(
        "format" => BRIDGE_FORMAT,
        "version" => BRIDGE_VERSION,
        "name" => safe_name,
        "columns" => full["columns"],
        "rows" => full["rows"],
        "exportedAt" => round(Int, time() * 1000),
        "sourceLanguage" => "julia",
    )
    mkpath(bridge_dir_path())
    path = bridge_file_path(safe_name)
    write(path, json_encode(doc))
    append_log!("cello.export -> $(replace(path, '\\' => '/'))")
    return table
end

function _cello_load(name)
    path = bridge_file_path(name)
    isfile(path) || error("Bridge table not found: $(replace(path, '\\' => '/'))")
    doc = json_decode(read(path, String))
    doc isa AbstractDict || error("Not a cello-bridge table document")
    get(doc, "format", nothing) == BRIDGE_FORMAT || error("Not a cello-bridge table document")
    ver = get(doc, "version", nothing)
    Int(ver) == BRIDGE_VERSION || error("Unsupported cello-bridge version: $(ver)")
    table_name = sanitize_bridge_name(get(doc, "name", name))
    columns = get(doc, "columns", String[])
    rows_raw = get(doc, "rows", Any[])
    cols = columns isa AbstractVector ? columns : String[]
    rows = rows_raw isa AbstractVector ? rows_raw : Any[]
    native = rows_to_native(cols, rows)
    try
        bind_user!(Symbol(table_name), native)
    catch
    end
    set_table_artifact!(native, table_name)
    append_log!("cello.load <- $(replace(path, '\\' => '/'))")
    return native
end

const CELLO = CelloAPI()
const CONSOLE = ConsoleAPI()

const HIDDEN_NAMES = Set{Symbol}([
    :eval, :include, :Base, :Core, :Main, :CelloUser,
    :cello, :console, :ans, :println, :print,
])

# Soft-scope + include_string: names()/isdefined lag until top-level return, but
# Core.eval(mod, :name) can still read values. Track assigned names ourselves.
const KNOWN_BINDINGS = Set{String}()

"""
Install print/println in the user module so cell output goes to Console logs
without redirect_stdout (which flips isinteractive and soft-scope globals).
"""
function install_print_hooks!(mod::Module)
    Core.eval(
        mod,
        quote
            function println(args...)
                bits = String[]
                for a in args
                    push!(bits, a isa AbstractString ? String(a) : sprint(Base.print, a))
                end
                $(append_log!)(bits...)
                return nothing
            end
            function print(args...)
                bits = String[]
                for a in args
                    push!(bits, a isa AbstractString ? String(a) : sprint(Base.print, a))
                end
                $(append_log!)(bits...)
                return nothing
            end
        end,
    )
end

function reset_user_ns!()
    USER_MOD[] = Module(:CelloUser)
    empty!(KNOWN_BINDINGS)
    bind_user!(:cello, CELLO)
    bind_user!(:console, CONSOLE)
    install_print_hooks!(USER_MOD[])
    clear_artifacts!()
end

function remember_bindings!(code::AbstractString)
    for name in assigned_names(code)
        push!(KNOWN_BINDINGS, name)
    end
    # Also absorb anything names() already exposes.
    mod = USER_MOD[]
    for name in names(mod; all=true, imported=true)
        name in HIDDEN_NAMES && continue
        s = string(name)
        startswith(s, "#") && continue
        startswith(s, "_") && continue
        push!(KNOWN_BINDINGS, s)
    end
end

function read_binding(name::AbstractString)
    mod = USER_MOD[]
    sym = Symbol(name)
    try
        return true, Core.eval(mod, sym)
    catch
        return false, nothing
    end
end

function user_names()::Vector{String}
    out = String[]
    for name in KNOWN_BINDINGS
        ok, _ = read_binding(name)
        if ok
            push!(out, name)
        end
    end
    return sort(unique(out))
end

function snapshot_tabular_env()
    out = Dict{String,Any}()
    for name in user_names()
        ok, value = read_binding(name)
        if ok && is_tabular(value)
            out[name] = tabular_fingerprint(value)
        end
    end
    return out
end

function truncate_chars(text::AbstractString, max_chars::Int)
    s = String(text)
    if ncodeunits(s) <= max_chars && length(s) <= max_chars
        return Dict("text" => s, "truncated" => false)
    end
    chars = collect(s)
    if length(chars) <= max_chars
        return Dict("text" => s, "truncated" => false)
    end
    keep = max(0, max_chars - 1)
    return Dict("text" => join(chars[1:keep]) * "…", "truncated" => true)
end

function preview_value(value)
    if value === nothing
        return Dict("kind" => "null", "preview" => "nothing")
    elseif value isa Bool
        return Dict("kind" => "boolean", "preview" => value ? "true" : "false")
    elseif value isa Number
        return Dict("kind" => "number", "preview" => string(value))
    elseif value isa AbstractString
        return Dict("kind" => "string", "preview" => json_encode(value))
    elseif value isa Function
        return Dict("kind" => "function", "preview" => "ƒ()")
    elseif value isa AbstractVector
        if is_tabular(value)
            return Dict("kind" => "object", "preview" => "table($(length(value)) rows)")
        end
        return Dict("kind" => "array", "preview" => "Vector($(length(value)))")
    elseif value isa AbstractDict
        keys_list = collect(keys(value))
        shown = join(string.(keys_list[1:min(end, 4)]), ", ")
        if length(keys_list) > 4
            shown *= ", …"
        end
        return Dict("kind" => "object", "preview" => "{" * shown * "}")
    elseif value isa NamedTuple
        return Dict("kind" => "object", "preview" => "NamedTuple")
    elseif value isa Tuple
        return Dict("kind" => "array", "preview" => "Tuple($(length(value)))")
    else
        return Dict("kind" => "object", "preview" => string(typeof(value)))
    end
end

function detail_for(value)
    if value === nothing
        return Dict("form" => "scalar", "text" => "nothing")
    elseif value isa Bool
        return Dict("form" => "scalar", "text" => value ? "true" : "false")
    elseif value isa Number
        text = truncate_chars(string(value), CELLO_ENV_SCALAR_MAX)["text"]
        return Dict("form" => "scalar", "text" => text)
    elseif value isa AbstractString
        truncated = truncate_chars(value, CELLO_ENV_STRING_MAX)
        return Dict("form" => "scalar", "text" => truncated["text"])
    elseif value isa Function
        return Dict("form" => "function", "text" => "ƒ()")
    elseif is_tabular(value)
        normalized = normalize_rows(value)
        columns = normalized["columns"]
        total_cols = length(columns)
        shown_cols = columns[1:min(end, CELLO_ENV_TABLE_COLS)]
        all_rows = normalized["rows"]
        total_rows = length(value isa AbstractVector ? value : all_rows)
        row_take = min(length(all_rows), CELLO_ENV_TABLE_ROWS)
        rows = all_rows[1:row_take]
        # Restrict columns in preview
        trimmed = Any[]
        for row in rows
            if row isa AbstractDict
                push!(trimmed, Dict{String,Any}(col => get(row, col, nothing) for col in shown_cols))
            else
                push!(trimmed, row)
            end
        end
        return Dict(
            "form" => "table",
            "columns" => shown_cols,
            "rows" => trimmed,
            "truncated" => total_rows > row_take || total_cols > length(shown_cols),
            "totalRows" => total_rows,
            "totalCols" => total_cols,
        )
    elseif value isa AbstractVector || value isa Tuple
        total = length(value)
        take = min(total, CELLO_ENV_VECTOR_MAX)
        return Dict(
            "form" => "vector",
            "values" => String[string(scalarize(v)) for v in collect(value)[1:take]],
            "truncated" => total > take,
            "total" => total,
        )
    elseif value isa AbstractDict
        keys_list = collect(keys(value))
        total = length(keys_list)
        take = min(total, CELLO_ENV_LIST_MAX)
        entries = Any[]
        for key in keys_list[1:take]
            preview = preview_value(value[key])["preview"]
            push!(entries, Dict("name" => string(key), "preview" => preview))
        end
        return Dict(
            "form" => "list",
            "entries" => entries,
            "truncated" => total > take,
            "total" => total,
        )
    else
        text = truncate_chars(sprint(show, MIME("text/plain"), value), CELLO_ENV_STRING_MAX)
        return Dict("form" => "summary", "text" => text["text"], "tooLarge" => text["truncated"])
    end
end

function snapshot_env()
    out = Any[]
    for name in user_names()
        ok, value = read_binding(name)
        ok || continue
        preview = preview_value(value)
        binding = Dict{String,Any}(
            "name" => name,
            "kind" => preview["kind"],
            "preview" => preview["preview"],
        )
        detail = detail_for(value)
        if detail !== nothing
            binding["detail"] = detail
        end
        push!(out, binding)
    end
    return out
end

function assigned_names(code::AbstractString)::Vector{String}
    names_out = String[]
    try
        expr = Meta.parse("begin\n" * String(code) * "\nend")
        _collect_assigns!(names_out, expr)
    catch
    end
    return names_out
end

function _collect_assigns!(out::Vector{String}, expr)
    if expr isa Expr
        if expr.head === :(=) && !isempty(expr.args)
            lhs = expr.args[1]
            if lhs isa Symbol
                push!(out, string(lhs))
            end
        end
        for arg in expr.args
            _collect_assigns!(out, arg)
        end
    end
end

function capture_native_table!(code::AbstractString, visible, before::AbstractDict)
    if is_tabular(visible)
        match_name = nothing
        for name in user_names()
            ok, value = read_binding(name)
            if ok && value === visible
                match_name = name
                break
            end
        end
        set_table_artifact!(visible, match_name === nothing ? "result" : match_name)
        return true
    end

    after = snapshot_tabular_env()
    changed = String[]
    for (name, fingerprint) in after
        prev = get(before, name, nothing)
        if prev === nothing || prev != fingerprint
            push!(changed, name)
        end
    end
    assigned = [n for n in assigned_names(code) if haskey(after, n)]
    candidates = unique(vcat(changed, assigned))
    isempty(candidates) && return false
    chosen = candidates[end]
    ok, value = read_binding(chosen)
    (ok && is_tabular(value)) || return false
    set_table_artifact!(value, chosen)
    return true
end

function run_eval(req::AbstractDict)
    clear_artifacts!()
    code = string(get(req, "code", ""))
    cell_id = string(get(req, "cellId", ""))
    err = nothing
    interrupted = false
    before = snapshot_tabular_env()
    visible = nothing

    # No redirect_stdout: keep the session interactive so module globals from
    # include_string bind normally. println/print are hooked in USER_MOD.
    try
        visible = include_string(USER_MOD[], code, "cello")
        STATE["last_visible"] = visible
        remember_bindings!(code)
        if visible !== nothing
            # Mirror REPL display for the last expression.
            append_log!(sprint(show, MIME("text/plain"), visible))
        end
    catch e
        remember_bindings!(code)
        if e isa InterruptException
            interrupted = true
            append_log!("InterruptException")
        else
            err = sprint(showerror, e, catch_backtrace())
            lines = split(err, '\n')
            if length(lines) > 12
                err = join(lines[1:12], '\n')
            end
        end
    end

    if STATE["table"] === nothing && err === nothing
        try
            capture_native_table!(code, visible, before)
        catch
        end
    end

    plot = STATE["plot"]
    if plot isa AbstractDict
        plot = merge(Dict{String,Any}(plot), Dict{String,Any}("cellId" => cell_id))
    end
    table = STATE["table"]
    if table isa AbstractDict
        table = merge(Dict{String,Any}(table), Dict{String,Any}("cellId" => cell_id))
    end

    return Dict{String,Any}(
        "type" => "result",
        "id" => get(req, "id", nothing),
        "logs" => copy(STATE["logs"]::Vector{String}),
        "plot" => plot,
        "table" => table,
        # Env filled at top-level after this returns (soft-scope visibility).
        "env" => Any[],
        "error" => err,
        "interrupted" => interrupted,
    )
end

function run_complete(req::AbstractDict)
    # Completions deferred — keep the shared op without faking rich results.
    return Dict{String,Any}(
        "type" => "completions",
        "id" => get(req, "id", nothing),
        "prefix" => "",
        "items" => Any[],
        "error" => nothing,
    )
end

function handle_cwd(req::AbstractDict)
    target = get(req, "path", nothing)
    err = nothing
    if target isa AbstractString && !isempty(strip(target))
        try
            cd(strip(target))
            STATE["has_project_cwd"] = true
        catch e
            err = sprint(showerror, e)
        end
    else
        STATE["has_project_cwd"] = false
    end
    return Dict{String,Any}(
        "type" => "result",
        "id" => get(req, "id", nothing),
        "logs" => String[],
        "plot" => nothing,
        "table" => nothing,
        "env" => Any[],
        "error" => err,
        "cwd" => replace(pwd(), '\\' => '/'),
    )
end

# Request loop must stay at true top-level (not inside a `function`).
# Soft-scope + include_string into USER_MOD only exposes new globals to
# names()/isdefined once we return to top-level — Env snapshot needs that.
emit(Dict("type" => "boot", "phase" => "init"))
# Scripts default to exit-on-SIGINT; Cancel needs it delivered as InterruptException.
Base.exit_on_sigint(false)
reset_user_ns!()

# Warm the real eval path before ready. The host no longer keeps the process on
# `--compile=min` for life (that made Windows cell eval interpret-heavy and
# false-timeout at 180s). Warmup still pulls first-use JIT for stdlib + cello
# helpers into the boot window so the first user cell is not a cold cliff.
emit(Dict("type" => "boot", "phase" => "warmup"))
try
    let warmup = Dict{String,Any}(
            "id" => "__cello_warmup__",
            "code" => """
                using Random
                using Statistics
                println("cello-warmup")
                xs = rand(MersenneTwister(1), 64)
                _ = mean(xs)
                _ = quantile(xs, (0.25, 0.75))
                # Tiny loop so for/index methods are compiled (bootstrap-like).
                acc = 0.0
                for i in 1:32
                    acc += xs[mod1(i, length(xs))]
                end
                rows = [Dict("n" => 1), Dict("n" => 2)]
                cello.table(rows, "warmup_rows")
                cello.plot(Dict(
                    "title" => "warmup",
                    "kind" => "bar",
                    "labels" => ["a", "b"],
                    "values" => [1.0, 2.0],
                ))
                (acc = acc, n = length(xs))
                """,
            "cellId" => "__cello_warmup__",
        )
        local result = run_eval(warmup)
        result["env"] = snapshot_env()
        json_encode(result)
    end
    handle_cwd(Dict{String,Any}("id" => "__cello_warmup_cwd__", "path" => nothing))
    reset_user_ns!()
catch err
    # Still become ready — host can run cells — but surface warmup failure on stderr
    # for desktop diagnostics (Windows Event / electron stderr capture).
    try
        println(stderr, "cello julia warmup failed: ", sprint(showerror, err))
        flush(stderr)
    catch
    end
end

emit(Dict("type" => "boot", "phase" => "ready"))
emit(Dict("type" => "ready", "language" => "julia", "version" => string(VERSION)))

while true
    local raw
    try
        eof(stdin) && break
        raw = readline(stdin; keep=false)
    catch e
        # Late SIGINT after an eval finished — nothing to cancel.
        e isa InterruptException && continue
        rethrow()
    end
    if isempty(raw)
        continue
    end
    if startswith(raw, '\ufeff')
        raw = raw[nextind(raw, firstindex(raw)):end]
    end
    raw = strip(raw)
    isempty(raw) && continue

    local req = nothing
    local decode_ok = true
    try
        req = json_decode(raw)
    catch
        decode_ok = false
    end
    if !decode_ok
        emit(Dict(
            "type" => "result",
            "id" => nothing,
            "error" => "invalid request",
            "logs" => String[],
            "plot" => nothing,
            "table" => nothing,
            "env" => Any[],
        ))
        continue
    end

    if !(req isa AbstractDict) || !haskey(req, "op")
        emit(Dict(
            "type" => "result",
            "id" => nothing,
            "error" => "invalid request",
            "logs" => String[],
            "plot" => nothing,
            "table" => nothing,
            "env" => Any[],
        ))
        continue
    end

    op = get(req, "op", nothing)
    if op == "ping"
        emit(Dict("type" => "pong", "id" => get(req, "id", nothing)))
        continue
    elseif op == "cwd"
        emit(handle_cwd(req))
        continue
    elseif op == "reset"
        reset_user_ns!()
        emit(Dict(
            "type" => "result",
            "id" => get(req, "id", nothing),
            "logs" => String["Kernel cleared."],
            "plot" => nothing,
            "table" => nothing,
            "env" => Any[],
            "error" => nothing,
        ))
        continue
    elseif op == "eval"
        local result
        local eval_ok = true
        local eval_err = nothing
        try
            result = run_eval(req)
        catch e
            eval_ok = false
            eval_err = e
        end
        if !eval_ok && eval_err isa InterruptException
            emit(Dict(
                "type" => "result",
                "id" => get(req, "id", nothing),
                "logs" => copy(STATE["logs"]::Vector{String}),
                "plot" => STATE["plot"],
                "table" => STATE["table"],
                "env" => snapshot_env(),
                "error" => nothing,
                "interrupted" => true,
            ))
        elseif eval_ok
            result["env"] = snapshot_env()
            emit(result)
        else
            emit(Dict(
                "type" => "result",
                "id" => get(req, "id", nothing),
                "logs" => copy(STATE["logs"]::Vector{String}),
                "plot" => STATE["plot"],
                "table" => STATE["table"],
                "env" => snapshot_env(),
                "error" => sprint(showerror, eval_err),
            ))
        end
        continue
    elseif op == "complete"
        local creult
        local complete_ok = true
        local complete_err = nothing
        try
            creult = run_complete(req)
        catch e
            complete_ok = false
            complete_err = e
        end
        if complete_ok
            emit(creult)
        else
            emit(Dict(
                "type" => "completions",
                "id" => get(req, "id", nothing),
                "prefix" => "",
                "items" => Any[],
                "error" => sprint(showerror, complete_err),
            ))
        end
        continue
    end

    emit(Dict(
        "type" => "result",
        "id" => get(req, "id", nothing),
        "error" => "unknown op: $(op)",
        "logs" => String[],
        "plot" => nothing,
        "table" => nothing,
        "env" => Any[],
    ))
end
