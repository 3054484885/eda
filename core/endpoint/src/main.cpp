#include "json.hpp"
#include <array>
#include <iostream>
#include <map>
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
using Point=std::array<long long,2>;
static void need(bool yes){if(!yes)throw std::runtime_error("invalid_request");}
static void keys(const json& j,std::initializer_list<const char*> names){need(j.is_object()&&j.size()==names.size());for(auto n:names)need(j.contains(n));}
static std::string id(const json& j){need(j.is_string());auto s=j.get<std::string>();need(!s.empty()&&s.size()<=512);return s;}
static bool axis_up(const json& j){need(j=="up"||j=="down");return j=="up";}
static Point point(const json& j){need(j.is_array()&&j.size()==2);Point p{};for(std::size_t i=0;i<2;++i){need(j[i].is_number_integer());need(j[i]>=-10000000&&j[i]<=10000000);p[i]=j[i].get<long long>();}return p;}
int main(){
#ifdef _WIN32
 _setmode(_fileno(stdin),_O_BINARY);_setmode(_fileno(stdout),_O_BINARY);
#endif
 try{
  std::string input;char buffer[8192];while(std::cin){std::cin.read(buffer,sizeof(buffer));auto n=static_cast<std::size_t>(std::cin.gcount());need(input.size()+n<=4*1024*1024);input.append(buffer,n);}need(!std::cin.bad());
  struct Frame{bool object;std::set<std::string> keys;};std::vector<Frame> frames;
  auto callback=[&](int,json::parse_event_t event,json& value){
   if(event==json::parse_event_t::object_start||event==json::parse_event_t::array_start){need(frames.size()<24);frames.push_back({event==json::parse_event_t::object_start,{}});}
   else if(event==json::parse_event_t::key){need(!frames.empty()&&frames.back().object);need(frames.back().keys.insert(value.get<std::string>()).second);}
   else if(event==json::parse_event_t::object_end||event==json::parse_event_t::array_end){need(!frames.empty());frames.pop_back();}return true;
  };
  auto request=json::parse(input,callback);need(request.is_object()&&request.contains("schema_version"));
  const bool v4=request["schema_version"].is_number_integer()&&request["schema_version"]==4;
  const bool v3=(request["schema_version"].is_number_integer()&&request["schema_version"]==3)||v4;
  if(v3)keys(request,{"schema_version","unit","axis","pins","segments","points"});else keys(request,{"schema_version","unit","axis","pins","segments"});
  need(request["schema_version"].is_number_integer()&&(request["schema_version"]==1||request["schema_version"]==2||v3));
  const bool v2=request["schema_version"]==2||v3;
  need(request["unit"]=="sch-raw-0.01inch"&&request["axis"]=="up");
  need(request["pins"].is_array()&&request["segments"].is_array()&&request["pins"].size()<=4096&&request["segments"].size()<=4096);
  struct Segment{std::string id,group;Point a,b;};std::vector<Segment> segments;std::set<std::string> seen;
  for(const auto& s:request["segments"]){if(v2)keys(s,{"id","group","start","end","axis"});else keys(s,{"id","group","start","end"});auto name=id(s["id"]);need(seen.insert(name).second);auto a=point(s["start"]),b=point(s["end"]);if(v2&&!axis_up(s["axis"])){a[1]=-a[1];b[1]=-b[1];}need(a!=b);segments.push_back({name,id(s["group"]),a,b});}
  struct Carrier{std::string id,group;Point p;};std::vector<Carrier> carriers;
  if(v3){need(request["points"].is_array()&&request["points"].size()<=4096&&request["points"].size()+segments.size()<=4096);
   for(const auto& item:request["points"]){keys(item,{"id","group","point","axis"});auto name=id(item["id"]);need(seen.insert(name).second);auto p=point(item["point"]);if(!axis_up(item["axis"]))p[1]=-p[1];carriers.push_back({name,id(item["group"]),p});}}
  auto rows=json::array();seen.clear();std::size_t total_hits=0;
  for(const auto& pin:request["pins"]){if(v2)keys(pin,{"id","origin","local","origin_axis","local_axis","rotation"});else keys(pin,{"id","origin","local"});auto name=id(pin["id"]);need(seen.insert(name).second);auto a=point(pin["origin"]),b=point(pin["local"]);if(v2){if(!axis_up(pin["origin_axis"]))a[1]=-a[1];if(!axis_up(pin["local_axis"]))b[1]=-b[1];need(pin["rotation"].is_number_integer());const auto& rotation=pin["rotation"];need(rotation==0||rotation==90||rotation==180||rotation==270);const auto x=b[0],y=b[1];if(rotation==90)b={-y,x};else if(rotation==180)b={-x,-y};else if(rotation==270)b={y,-x};}Point p{a[0]+b[0],a[1]+b[1]};auto hits=json::array(),interiors=json::array();
   for(const auto& s:segments){auto entry=json{{"segment_id",s.id},{"group",s.group}};if(p==s.a||p==s.b){need(++total_hits<=65536);hits.push_back(entry);}
    else if((s.a[0]==s.b[0]&&p[0]==s.a[0]&&p[1]>std::min(s.a[1],s.b[1])&&p[1]<std::max(s.a[1],s.b[1]))||(s.a[1]==s.b[1]&&p[1]==s.a[1]&&p[0]>std::min(s.a[0],s.b[0])&&p[0]<std::max(s.a[0],s.b[0]))){need(++total_hits<=65536);interiors.push_back(entry);}
   }auto row=json{{"id",name},{"point",p},{"endpoint_hits",hits},{"interior_hits",interiors}};
   if(v3){auto point_hits=json::array();for(const auto& c:carriers)if(p==c.p){need(++total_hits<=65536);point_hits.push_back({{"point_id",c.id},{"group",c.group}});}row["point_hits"]=point_hits;}rows.push_back(row);
  }
  auto output=json{{"schema_version",v4?4:v3?3:v2?2:1},{"kind","exact-wire-endpoints"},{"unit","sch-raw-0.01inch"},{"axis","up"},{"rows",rows},{"electrical_connectivity","not-verified"}};
  if(v4){
   // Orthogonal closed-set geometry only. Never merge distinct source groups.
   std::vector<Segment> all=segments;for(const auto& c:carriers)all.push_back({c.id,c.group,c.p,c.p});
   for(const auto& s:all)need(s.a[0]==s.b[0]||s.a[1]==s.b[1]);
   std::vector<std::size_t> parent(all.size());std::iota(parent.begin(),parent.end(),0);
   const auto root=[&](std::size_t i){while(parent[i]!=i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
   auto crossings=json::array();
   for(std::size_t i=0;i<all.size();++i)for(std::size_t j=0;j<i;++j){
    const auto& a=all[i];const auto& b=all[j];Point lo{},hi{};bool overlap=true;
    for(std::size_t k=0;k<2;++k){lo[k]=std::max(std::min(a.a[k],a.b[k]),std::min(b.a[k],b.b[k]));hi[k]=std::min(std::max(a.a[k],a.b[k]),std::max(b.a[k],b.b[k]));if(lo[k]>hi[k])overlap=false;}
    if(!overlap)continue;
    if(a.group==b.group){parent[root(i)]=root(j);continue;}
    need(crossings.size()<65536);
    const bool ae=lo==a.a||lo==a.b,be=lo==b.a||lo==b.b;
    const std::string kind=lo!=hi?"collinear-overlap":ae&&be?"endpoint-endpoint":ae||be?"endpoint-interior":"interior-crossing";
    crossings.push_back({{"a_id",a.id},{"a_group",a.group},{"b_id",b.id},{"b_group",b.group},{"kind",kind},{"bounds",json::array({lo,hi})}});
   }
   std::map<std::string,std::map<std::size_t,std::vector<std::string>>> groups;
   for(std::size_t i=0;i<all.size();++i)groups[all[i].group][root(i)].push_back(all[i].id);
   auto summaries=json::array();for(const auto& [name,parts]:groups){auto components=json::array();for(const auto& [key,ids]:parts){(void)key;components.push_back(ids);}summaries.push_back({{"group",name},{"components",components}});}
   output["wire_geometry"]={{"groups",summaries},{"cross_group_intersections",crossings},{"electrical_connectivity","not-verified"}};
  }
  std::cout<<output.dump()<<'\n';return 0;
 }catch(const std::exception&){std::cout<<"{\"schema_version\":1,\"status\":\"invalid\",\"reason\":\"invalid_request\"}\n";return 2;}
}
