"""Conservative, deterministic parameter support diagnostics, not verification."""
from decimal import Decimal, InvalidOperation
import re

VERSION = "field-support-v1"
SCOPE = "Explicit bounded rules only; not engineering verification or condition-completeness proof"
NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?"
CATEGORIES = {
    "absolute maximum ratings": "absolute-maximum", "absolute maximum rating": "absolute-maximum",
    "绝对最大额定值": "absolute-maximum", "绝对最大值": "absolute-maximum",
    "recommended operating conditions": "recommended", "recommended conditions": "recommended",
    "推荐工作条件": "recommended", "推荐工作条件参数": "recommended",
    "typical characteristics": "typical", "typical performance characteristics": "typical",
    "典型特性": "typical"}
STATISTICS = {"min": "minimum", "minimum": "minimum", "max": "maximum", "maximum": "maximum",
              "typ": "typical", "typical": "typical", "value": "value", "值": "value",
              "最小值": "minimum", "最大值": "maximum", "典型值": "typical"}
UNITS = {"V", "mV", "uV", "µV", "μV", "A", "mA", "uA", "µA", "μA", "W", "mW",
         "Hz", "kHz", "MHz", "F", "uF", "µF", "nF", "pF", "H", "uH", "µH", "nH",
         "Ohm", "ohm", "Ω", "kΩ", "%", "s", "ms", "us", "ns", "degC", "°C"}
CONDITION_KEYS = {"temperature", "ambient temperature", "junction temperature", "input voltage", "supply voltage",
                  "load current", "output current", "frequency", "ta", "tj", "vin", "vout", "iout", "温度", "输入电压", "负载电流"}


def norm(value):
    return re.sub(r"[\s_-]+", " ", str(value)).strip().casefold()


def decimal(value):
    if type(value) is bool or value is None or not re.fullmatch(NUMBER, str(value).strip()):
        return None
    try:
        number = Decimal(str(value).strip())
        return number if number.is_finite() else None
    except InvalidOperation:
        return None


def check(field, version, document, identity_status):
    checks = []
    observations = {}
    def add(dimension, state, reason):
        checks.append({"dimension": dimension, "state": state, "reason": reason})
    def result():
        states = {c["state"] for c in checks}
        state = "contradicted" if "contradicted" in states else "requires-review" if "requires-review" in states else "rule-supported"
        if field.get("value_state") == "unknown": state = "unknown"
        return {"ruleset": VERSION, "state": state, "checks": checks, "observations": observations, "scope": SCOPE}
    if field.get("value_state") == "unknown":
        add("value", "requires-review", "value-not-extracted")
        return result()
    if version < 3 or field.get("semantic_binding") is None:
        # A missing number is detectable; its presence cannot identify a column.
        number = decimal(field["value"])
        quotes = [field["evidence"]["quote"]] if field.get("evidence") else []
        quotes += [a["quote"] for a in field.get("supporting_evidence", [])]
        tokens = [decimal(m.group()) for quote in quotes for m in re.finditer(
            r"(?<![\w.])" + NUMBER + r"(?![\w.])", quote)]
        if number is not None and number not in tokens:
            add("value", "contradicted", "claimed-number-absent-from-all-quotes")
        add("binding", "requires-review", "explicit-table-binding-unavailable")
        return result()
    binding = field["semantic_binding"]
    anchor = field.get("evidence")
    if not anchor:
        add("binding", "requires-review", "primary-evidence-unavailable")
        return result()
    page = document["pages"][anchor["page"] - 1]
    table = next((t for t in page["tables"] if t["id"] == anchor["block_id"]), None)
    if table is None:
        add("binding", "requires-review", "primary-is-not-a-table")
        return result()
    import structure_chunks as sc
    row_index = binding["row"]
    columns = [binding["value_column"], binding["parameter_column"]]
    if binding["unit_column"] is not None: columns.append(binding["unit_column"])
    if row_index >= len(table["rows"]) or any(c >= len(table["rows"][row_index]) for c in columns):
        add("binding", "contradicted", "cell-position-out-of-range")
        return result()
    row = table["rows"][row_index]
    geometry = table.get("row_cells")
    observations.update(page=page["page"], block_id=table["id"], row_index=row_index,
                        selected_row=row, header=table.get("header"),
                        row_cells=geometry[row_index] if geometry else None)
    # Quotes must cover the selected row, not a nearby row with a matching value.
    if " ".join(sc.rows_text([row]).split()) not in " ".join(anchor["quote"].split()):
        add("binding", "contradicted", "selected-row-not-covered-by-primary-quote")
    known_header = sc.usable_header(table)
    if not known_header:
        add("header", "requires-review", "header-unresolved")
    elif not table["header"]["external"] and row_index == 0:
        add("binding", "contradicted", "header-row-cannot-be-data")
    raw_value = row[binding["value_column"]]
    left, right = decimal(field["value"]), decimal(raw_value)
    if left is None or right is None:
        add("value", "requires-review", "not-a-supported-explicit-number")
    else:
        add("value", "rule-supported" if left == right else "contradicted", "exact-bound-cell-number")
    match = re.fullmatch(r"(.+)_(minimum|maximum|typical|value)", field["field"])
    parameter, statistic = (match[1], match[2]) if match else (None, None)
    aliases = {"supply": "supply voltage"}
    expected = aliases.get(norm(parameter), norm(parameter)) if parameter else None
    observed_parameter = row[binding["parameter_column"]]
    if parameter is None or not isinstance(observed_parameter, str) or not observed_parameter.strip():
        add("field", "requires-review", "field-name-or-parameter-not-supported")
    else:
        add("field", "rule-supported" if expected == norm(observed_parameter) else "contradicted", "exact-parameter-name")
    if known_header:
        names = table["header"]["names"]
        parameter_label = norm(names[binding["parameter_column"]])
        if parameter_label not in {"parameter", "characteristic", "characteristics", "symbol", "参数", "特性", "符号"}:
            add("field", "requires-review", "unrecognized-parameter-column")
        header = str(names[binding["value_column"]]).strip()
        h = re.fullmatch(r"(.+?)\s*[（(]([^()（）]+)[）)]", header)
        statistic_label, header_unit = (h[1], h[2].strip()) if h else (header, None)
        actual_statistic = STATISTICS.get(norm(statistic_label).rstrip('.'))
        if statistic is None or actual_statistic is None:
            add("statistic", "requires-review", "statistic-header-or-field-unsupported")
        else:
            add("statistic", "rule-supported" if statistic == actual_statistic else "contradicted", "bound-column-statistic")
        unit_column = binding["unit_column"]
        actual_unit = header_unit
        unit_columns = [i for i, name in enumerate(names) if norm(name) in {"unit", "units", "单位"}]
        if len(unit_columns) > 1:
            add("unit", "requires-review", "multiple-unit-columns-ambiguous")
        # A binding cannot conceal a visible Unit column by selecting header
        # units only. Inspect all recognized unit cells for contradictions.
        if header_unit is not None:
            for index in unit_columns:
                if row[index] is not None and row[index] != "" and row[index] != header_unit:
                    add("unit", "contradicted", "header-and-unit-cell-disagree")
        if unit_column is not None:
            if norm(names[unit_column]) not in {"unit", "units", "单位"}:
                add("unit", "requires-review", "unrecognized-unit-column")
                actual_unit = None
            else:
                actual_unit = row[unit_column]
        if actual_unit not in UNITS:
            add("unit", "requires-review", "unit-absent-or-unsupported")
        else:
            add("unit", "rule-supported" if field["unit"] == actual_unit else "contradicted", "exact-unit-no-conversion")
    supporting = field["supporting_evidence"]
    def support(index):
        return supporting[index] if index is not None and index < len(supporting) else None
    headings = [(b["bbox"][3], b, CATEGORIES[norm(b["text"])]) for b in page["blocks"]
                if b["bbox"][3] <= table["bbox"][1] and norm(b["text"]) in CATEGORIES]
    cat_anchor = support(binding["category_support"])
    if not headings or cat_anchor is None:
        add("category", "requires-review", "category-heading-unavailable")
    else:
        _, heading, category = max(headings, key=lambda x: x[0])
        if cat_anchor["page"] != page["page"] or cat_anchor["block_id"] != heading["id"] or cat_anchor["role"] != "header" or norm(cat_anchor["quote"]) != norm(heading["text"]):
            add("category", "contradicted", "category-anchor-is-not-nearest-complete-heading")
        else:
            add("category", "rule-supported" if field["category"] == category else "contradicted", "nearest-recognized-category-heading")
        for block in page["blocks"]:
            if heading["bbox"][3] < block["bbox"][1] < table["bbox"][1]:
                keyed = re.fullmatch(r"\s*([^:=]+?)\s*[:=]\s*(.*?)\s*", block["text"])
                if not keyed or norm(keyed[1]) not in CONDITION_KEYS:
                    add("category", "requires-review", "intervening-unclassified-context")
    if set(binding["condition_supports"]) != set(field["conditions"]):
        add("conditions", "contradicted", "condition-binding-keys-mismatch")
    if not field["conditions"]:
        add("conditions", "requires-review", "no-explicit-condition-binding")
    for key, value in field["conditions"].items():
        a = support(binding["condition_supports"].get(key))
        if a is None or a["page"] != page["page"] or a["role"] != "condition":
            add("conditions", "requires-review", "condition-anchor-unavailable")
            continue
        block = next((b for b in page["blocks"] if b["id"] == a["block_id"]), None)
        if block is None or norm(block["text"]) != norm(a["quote"]):
            add("conditions", "requires-review", "condition-needs-complete-text-block")
            continue
        parsed = re.fullmatch(r"\s*([^:=]+?)\s*[:=]\s*(.*?)\s*", block["text"])
        if not parsed or norm(parsed[1]) != norm(key):
            add("conditions", "requires-review", "condition-language-unsupported")
        else:
            # Do not normalize units or numbers in condition values.
            equal = parsed[2] == str(value) if type(value) is not bool else parsed[2] == str(value).lower()
            add("conditions", "rule-supported" if equal else "contradicted", "explicit-condition-key-value")
    declared_conditions = {norm(key): str(value) if type(value) is not bool else str(value).lower()
                           for key, value in field["conditions"].items()}
    for block in page["blocks"]:
        keyed = re.fullmatch(r"\s*([^:=]+?)\s*[:=]\s*(.*?)\s*", block["text"])
        if keyed and norm(keyed[1]) in CONDITION_KEYS and declared_conditions.get(norm(keyed[1])) != keyed[2]:
            add("conditions", "requires-review", "unbound-or-conflicting-explicit-page-condition")
    add("identity", "rule-supported" if identity_status == "source-metadata-consistent" else "requires-review", "metadata-consistency-not-authentication")
    return result()
