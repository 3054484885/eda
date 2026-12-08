#include "eda/rail.hpp"
#include "eda/range.hpp"
#include <array>
#include <optional>
#include <set>
#include <vector>
namespace eda::rail {
using json=nlohmann::json;
using Decimal=eda::range::Decimal;
namespace {
void require(bool condition) { if (!condition) throw Invalid("invalid_request"); }
void keys(const json& j,std::initializer_list<const char*> expected) {
    require(j.is_object() && j.size()==expected.size());
    for (const auto* key:expected) require(j.contains(key));
}
bool id_valid(const json& j) {
    if (!j.is_string()) return false;
    const auto& id=j.get_ref<const std::string&>();
    auto alnum=[](char c) { return (c>='a' && c<='z') || (c>='A' && c<='Z') || (c>='0' && c<='9'); };
    if (id.empty() || id.size()>64 || !alnum(id.front())) return false;
    for (char c:id) if (!alnum(c) && c!='.' && c!='_' && c!='-') return false;
    return true;
}
json parse(std::string_view input) {
    if (input.size()>4*1024*1024) throw Invalid("input_too_large");
    std::vector<std::set<std::string>> stack;
    auto callback=[&](int,json::parse_event_t event,json& value) {
        if (event==json::parse_event_t::object_start || event==json::parse_event_t::array_start) {
            if (stack.size()>=32) throw Invalid("depth_limit");
            stack.emplace_back();
        } else if (event==json::parse_event_t::key) {
            if (stack.empty() || !stack.back().insert(value.get<std::string>()).second) throw Invalid("duplicate_key");
        } else if (event==json::parse_event_t::object_end || event==json::parse_event_t::array_end) stack.pop_back();
        return true;
    };
    try { return json::parse(input.begin(),input.end(),callback); }
    catch (const json::exception&) { throw Invalid("malformed_json"); }
}
std::optional<Decimal> quantity(const json& j,char expected_dimension) {
    if (j.is_null()) return {};
    keys(j,{"value","unit"});
    require(j["value"].is_string() && j["unit"].is_string());
    Decimal number;
    try { number=Decimal::parse(j["value"].get_ref<const std::string&>()); }
    catch (const std::invalid_argument&) { throw Invalid("invalid_decimal"); }
    const auto& unit=j["unit"].get_ref<const std::string&>();
    int power=0;char dimension=0;
    if (unit=="V") dimension='V';
    else if (unit=="mV") { dimension='V';power=-3; }
    else if (unit=="uV") { dimension='V';power=-6; }
    else if (unit=="A") dimension='A';
    else if (unit=="mA") { dimension='A';power=-3; }
    else if (unit=="uA") { dimension='A';power=-6; }
    else throw Invalid("unsupported_unit");
    if (dimension!=expected_dimension) throw Invalid("dimension_mismatch");
    number=number.scaled(power);
    if (number.compare(Decimal::parse("0"))<0) throw Invalid("negative_dc_value");
    return number;
}
using Interval=std::array<std::optional<Decimal>,2>;
Interval voltage(const json& j,const char* reverse_code) {
    keys(j,{"lower","upper"});
    Interval out={quantity(j["lower"],'V'),quantity(j["upper"],'V')};
    if (out[0] && out[1] && out[0]->compare(*out[1])>0) throw Invalid(reverse_code);
    return out;
}
json normalized(const std::optional<Decimal>& q) { return q?json(q->canonical()):json(nullptr); }
struct Sink { std::string id;Interval voltage;std::optional<Decimal> demand; };
json sink_result(const Interval& source,const Sink& sink) {
    bool below=false,above=false;
    for (const auto& endpoint:source) if (endpoint) {
        below=below || (sink.voltage[0] && endpoint->compare(*sink.voltage[0])<0);
        above=above || (sink.voltage[1] && endpoint->compare(*sink.voltage[1])>0);
    }
    json reasons=json::array();
    if (below) reasons.push_back("source_voltage_below_sink_minimum");
    if (above) reasons.push_back("source_voltage_above_sink_maximum");
    if (!source[0]) reasons.push_back("missing_source_voltage_lower");
    if (!source[1]) reasons.push_back("missing_source_voltage_upper");
    if (!sink.voltage[0]) reasons.push_back("missing_sink_voltage_lower");
    if (!sink.voltage[1]) reasons.push_back("missing_sink_voltage_upper");
    bool missing=!source[0] || !source[1] || !sink.voltage[0] || !sink.voltage[1];
    std::string status=below || above?"outside":missing?"indeterminate":"covered";
    if (reasons.empty()) reasons.push_back("voltage_covered");
    return {{"instance_id",sink.id},{"voltage_status",status},{"reason_codes",std::move(reasons)},
            {"normalized",{{"voltage_lower",normalized(sink.voltage[0])},{"voltage_upper",normalized(sink.voltage[1])},{"worst_current",normalized(sink.demand)}}}};
}
}
json failure(std::string id,std::string reason) {
    return {{"schema_version",1},{"request_id",std::move(id)},{"status","invalid"},{"voltage_status","invalid"},{"current_status","invalid"},
            {"reason_codes",json::array({std::move(reason)})},{"sinks",json::array()},
            {"normalized",{{"source_voltage_lower",nullptr},{"source_voltage_upper",nullptr},{"source_guaranteed_current",nullptr},
                           {"known_demand_subtotal",nullptr},{"total_demand",nullptr},{"unknown_demand_count",nullptr},{"unknown_instance_ids",json::array()}}}};
}
json evaluate(std::string_view input) {
    auto j=parse(input);std::string id;
    if (j.is_object() && j.contains("request_id") && id_valid(j["request_id"])) id=j["request_id"].get<std::string>();
    try {
        keys(j,{"schema_version","request_id","source","sinks","model_state"});
        require(j["schema_version"].is_number_integer() && j["schema_version"]==1 && id_valid(j["request_id"]));
        require(j["model_state"]=="caller-declared-applicable" || j["model_state"]=="incomplete");
        keys(j["source"],{"instance_id","voltage","guaranteed_current"});
        require(id_valid(j["source"]["instance_id"]));
        require(j["sinks"].is_array() && !j["sinks"].empty() && j["sinks"].size()<=256);
        std::set<std::string> ids={j["source"]["instance_id"].get<std::string>()};
        auto source_voltage=voltage(j["source"]["voltage"],"source_voltage_reversed");
        auto capacity=quantity(j["source"]["guaranteed_current"],'A');
        std::vector<Sink> sinks;sinks.reserve(j["sinks"].size());
        for (const auto& item:j["sinks"]) {
            keys(item,{"instance_id","voltage","worst_current"});require(id_valid(item["instance_id"]));
            auto sink_id=item["instance_id"].get<std::string>();
            if (!ids.insert(sink_id).second) throw Invalid("duplicate_instance_id");
            sinks.push_back({std::move(sink_id),voltage(item["voltage"],"sink_voltage_reversed"),quantity(item["worst_current"],'A')});
        }
        auto out=failure(id,"compatible_under_declared_model");out["reason_codes"]=json::array();
        out["normalized"]["source_voltage_lower"]=normalized(source_voltage[0]);
        out["normalized"]["source_voltage_upper"]=normalized(source_voltage[1]);
        out["normalized"]["source_guaranteed_current"]=normalized(capacity);
        Decimal subtotal=Decimal::parse("0");bool voltage_outside=false,voltage_unknown=false;
        for (const auto& sink:sinks) {
            auto result=sink_result(source_voltage,sink);
            voltage_outside=voltage_outside || result["voltage_status"]=="outside";
            voltage_unknown=voltage_unknown || result["voltage_status"]=="indeterminate";
            out["sinks"].push_back(std::move(result));
            if (sink.demand) subtotal=subtotal.add_nonnegative(*sink.demand);
            else out["normalized"]["unknown_instance_ids"].push_back(sink.id);
        }
        auto unknown=out["normalized"]["unknown_instance_ids"].size();
        out["normalized"]["known_demand_subtotal"]=subtotal.canonical();
        out["normalized"]["unknown_demand_count"]=unknown;
        if (!unknown) out["normalized"]["total_demand"]=subtotal.canonical();
        bool current_outside=capacity && subtotal.compare(*capacity)>0;
        std::string current=current_outside?"outside":!capacity || unknown?"indeterminate":"covered";
        std::string voltage_status=voltage_outside?"outside":voltage_unknown?"indeterminate":"covered";
        if (voltage_outside) out["reason_codes"].push_back("sink_voltage_outside");
        if (voltage_unknown) out["reason_codes"].push_back("sink_voltage_incomplete");
        if (current_outside) out["reason_codes"].push_back("known_demand_exceeds_source_capacity");
        if (!capacity) out["reason_codes"].push_back("missing_source_guaranteed_current");
        if (unknown) out["reason_codes"].push_back("unknown_sink_demand");
        bool incomplete=j["model_state"]=="incomplete";
        if (incomplete) out["reason_codes"].push_back("model_incomplete");
        std::string status=voltage_outside || current_outside?"incompatible":
            voltage_unknown || current=="indeterminate" || incomplete?"indeterminate":"compatible-under-declared-model";
        out["status"]=status;out["voltage_status"]=voltage_status;out["current_status"]=current;
        if (out["reason_codes"].empty()) out["reason_codes"].push_back("compatible_under_declared_model");
        return out;
    } catch (const Invalid& e) { return failure(id,e.what()); }
    catch (const std::overflow_error&) { return failure(id,"arithmetic_budget"); }
}
}
