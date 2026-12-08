#include "eda/change.hpp"
#include <iostream>
#include <stdexcept>
using json=nlohmann::json;
namespace {
void expect(bool b,const char* label) { if(!b) throw std::runtime_error(label); }
json item(std::string id) { return {{"id",id},{"priority","required"},{"origin",{{"kind","user-declaration"},{"text","power"}}},{"criterion",{{"kind","range"},{"parameter","voltage"},{"conditions",json::object()},{"requested",{{"lower",{{"value","1"},{"unit","V"}}},{"upper",{{"value","5"},{"unit","V"}}}}}}}}; }
json request() { json r={{"schema_version",1},{"kind","product-requirements"},{"requirements_id","power01"},{"product_intent","power product"},{"items",json::array({item("r01"),item("r02")})}}; return {{"schema_version",1},{"request_id","test01"},{"baseline",r},{"proposed",r},{"locked_requirement_ids",json::array({"r01"})}}; }
json run(const json& j) { return eda::change::evaluate(j.dump()); }
}
int main() { try {
    auto r=request(); expect(run(r)["status"]=="unchanged","unchanged");
    r["proposed"]["items"][0]["criterion"]["requested"]["lower"]={{"value","1000"},{"unit","mV"}};
    expect(run(r)["status"]=="lock-conflict","equivalent unit remains change");
    r=request(); r["proposed"]["items"].erase(0);
    expect(run(r)["lock_checks"][0]["status"]=="removed","locked deletion");
    r=request(); r["proposed"]["items"][0]["id"]="r03";
    expect(run(r)["changes"].size()==2 && run(r)["status"]=="lock-conflict","rename remove plus add");
    r=request(); r["proposed"]["items"][1]["priority"]="preference";
    expect(run(r)["status"]=="changes-allowed" && run(r)["recheck_requirement_ids"].size()==2,"unlocked change full recheck");
    r=request(); std::swap(r["proposed"]["items"][0],r["proposed"]["items"][1]);
    expect(run(r)["global_changes"]==json::array({"item_order"}) && run(r)["changes"].empty(),"order only");
    r=request(); r["proposed"]["items"][0]["criterion"]["requested"]["lower"]["value"]="6";
    expect(run(r)["status"]=="invalid","range reused reversal precheck");
    r=request(); r["baseline"]["items"][0]["criterion"]["conditions"]["n"]=1;
    r["proposed"]["items"][0]["criterion"]["conditions"]["n"]=1.0;
    expect(run(r)["status"]=="lock-conflict","integer float distinction");
    bool duplicate=false;
    try { (void)eda::change::evaluate("{\"a\":1,\"a\":2}"); }
    catch(const eda::change::Invalid& e) { duplicate=std::string(e.what())=="duplicate_key"; }
    expect(duplicate,"duplicate should be rejected");
    std::cout<<"PASS library change cases including duplicate rejection\n"; return 0;
} catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; } }
