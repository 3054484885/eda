#include "json.hpp"
#include <array>
#include <iostream>
#include <numeric>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
using json=nlohmann::json;
using I=long long;
static void need(bool b){if(!b)throw std::runtime_error("invalid_request");}
static void keys(const json& j,std::initializer_list<const char*> names){need(j.is_object()&&j.size()==names.size());for(auto n:names)need(j.contains(n));}
static I integer(const json& j,I lo,I hi){need(j.is_number_integer()&&j>=lo&&j<=hi);return j.get<I>();}
static std::array<I,2> point(const json& j){need(j.is_array()&&j.size()==2);return {integer(j[0],-100000000,100000000),integer(j[1],-100000000,100000000)};}
struct F{I n,d;F(I a,I b=1){need(b!=0);if(b<0){a=-a;b=-b;}const auto g=std::gcd(a,b);n=a/g;d=b/g;}};
static bool less(F a,F b){return a.n*b.d<b.n*a.d;}
static bool equal(F a,F b){return a.n==b.n&&a.d==b.d;}
// Strings avoid precision loss in JavaScript even when rational numerators exceed 2^53.
static json fraction(F f){return {{"numerator",std::to_string(f.n)},{"denominator",std::to_string(f.d)}};}
int main(){
#ifdef _WIN32
 _setmode(_fileno(stdin),_O_BINARY);_setmode(_fileno(stdout),_O_BINARY);
#endif
 try{
  std::string input;char buffer[8192];while(std::cin){std::cin.read(buffer,sizeof(buffer));auto n=static_cast<std::size_t>(std::cin.gcount());need(input.size()+n<=4*1024*1024);input.append(buffer,n);}need(!std::cin.bad());
  struct Frame{bool object;std::set<std::string> names;};std::vector<Frame> frames;
  auto callback=[&](int,json::parse_event_t e,json& v){
   if(e==json::parse_event_t::object_start||e==json::parse_event_t::array_start){need(frames.size()<16);frames.push_back({e==json::parse_event_t::object_start,{}});}
   else if(e==json::parse_event_t::key){need(!frames.empty()&&frames.back().object);need(frames.back().names.insert(v.get<std::string>()).second);}
   else if(e==json::parse_event_t::object_end||e==json::parse_event_t::array_end){need(!frames.empty());frames.pop_back();}return true;
  };
  auto r=json::parse(input,callback);keys(r,{"schema_version","unit","bounds","segments"});
  need(r["schema_version"].is_number_integer()&&r["schema_version"]==1&&r["unit"]=="pcb-mil-1e-4");
  need(r["bounds"].is_array()&&r["bounds"].size()==2);const auto lo=point(r["bounds"][0]),hi=point(r["bounds"][1]);need(lo[0]<hi[0]&&lo[1]<hi[1]);
  need(r["segments"].is_array()&&r["segments"].size()<=8192);auto rows=json::array();std::set<std::string> seen;
  for(const auto& s:r["segments"]){keys(s,{"id","net","layer","width","start","end"});need(s["id"].is_string()&&s["net"].is_string());
   const auto id=s["id"].get<std::string>();need(!id.empty()&&id.size()<=512&&seen.insert(id).second&&s["net"].get<std::string>().size()<=512);
   (void)integer(s["layer"],1,4096);(void)integer(s["width"],1,100000000);
   const auto a=point(s["start"]),b=point(s["end"]);need(a!=b);F enter(0),exit(1);bool outside=false;
   for(std::size_t k=0;k<2;++k){const auto delta=b[k]-a[k];
    if(delta==0){if(a[k]<lo[k]||a[k]>hi[k])outside=true;continue;}
    F first(lo[k]-a[k],delta),last(hi[k]-a[k],delta);if(less(last,first))std::swap(first,last);
    if(less(enter,first))enter=first;if(less(last,exit))exit=last;
   }
   if(less(exit,enter))outside=true;
   json row={{"id",id},{"net",s["net"]},{"layer",s["layer"]},{"width",s["width"]},{"interval",nullptr},{"clipped_centerline",nullptr},{"boundary_points",json::array()}};
   if(outside){row["relation"]="outside";}else{
    const auto at=[&](F t){return std::array<F,2>{F(a[0]*t.d+(b[0]-a[0])*t.n,t.d),F(a[1]*t.d+(b[1]-a[1])*t.n,t.d)};};
    const auto encode=[&](F t){auto p=at(t);return json::array({fraction(p[0]),fraction(p[1])});};
    row["interval"]=json::array({fraction(enter),fraction(exit)});row["clipped_centerline"]=json::array({encode(enter),encode(exit)});
    row["relation"]=equal(enter,exit)?"point-touch":equal(enter,F(0))&&equal(exit,F(1))?"contained":"clipped";
    for(const auto t:{enter,exit}){auto p=at(t);auto sides=json::array();
     if(equal(p[0],F(lo[0])))sides.push_back("min-x");if(equal(p[0],F(hi[0])))sides.push_back("max-x");
     if(equal(p[1],F(lo[1])))sides.push_back("min-y");if(equal(p[1],F(hi[1])))sides.push_back("max-y");
     if(!sides.empty()&&(row["boundary_points"].empty()||row["boundary_points"][0]["point"]!=encode(t)))
      row["boundary_points"].push_back({{"point",encode(t)},{"sides",sides}});
    }
   }rows.push_back(row);
  }
  std::cout<<json{{"schema_version",1},{"kind","pcb-rectangle-centerline-clip"},{"unit","pcb-mil-1e-4"},{"rows",rows},
   {"copper_envelope","not-computed"},{"module_ownership","not-inferred"},{"host_write","not-run"}}.dump()<<'\n';return 0;
 }catch(const std::exception&){std::cout<<"{\"schema_version\":1,\"status\":\"invalid\",\"reason\":\"invalid_request\"}\n";return 2;}
}
