#include "analytic-relief.hpp"
#include "sha256.hpp"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <set>
#include <string>
#include <vector>

namespace fgmr {
namespace {
using Json=nlohmann::json;
using Point=fgm::Point;
void need(bool valid){if(!valid)throw fgm::Error("E_ANALYTIC_RELIEF");}
void fields(const Json& x,std::initializer_list<const char*> names){
    need(x.is_object()&&x.size()==names.size()&&std::ranges::all_of(names,[&](const char* k){return x.contains(k);}));
}
double number(const Json& x,double lo,double hi){
    need(x.is_number());
    const double v=x.get<double>();need(std::isfinite(v)&&v>=lo&&v<=hi);return v;
}
Point vector(const Json& x,double lo,double hi){
    need(x.is_array()&&x.size()==3);
    return {number(x[0],lo,hi),number(x[1],lo,hi),number(x[2],lo,hi)};
}
std::string str(const Json& x){need(x.is_string());return x.get<std::string>();}
double dot(const Point& a,const Point& b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
enum class Kind {box,sphere,sector};
struct Constraints {
    std::array<double,6> f{};
    std::size_t n{};
    void add(double v){need(n<f.size()&&std::isfinite(v));f[n++]=v;}
};
struct Primitive {
    Kind kind{};
    Point center{},half{};
    double clip{},ratio{},sn{},cs{};
    bool half_ring{};
    Constraints constraints(const Point& q) const{
        Constraints c;
        if(kind==Kind::box){
            for(std::size_t i=0;i<3;++i){c.add(q[i]-half[i]);c.add(-q[i]-half[i]);}
        }else if(kind==Kind::sphere){
            c.add(std::hypot(q[0],q[1],q[2])-half[0]);c.add(q[2]-clip);c.add(-q[2]-clip);
        }else{
            const double x=q[0]/half[0],y=q[1]/half[1],rho=std::hypot(x,y),s=std::min(half[0],half[1]);
            c.add(s*(rho-1));c.add(s*(ratio-rho));c.add(q[2]-half[2]);c.add(-q[2]-half[2]);
            c.add(s*(sn*x+cs*y));
            if(!half_ring)c.add(s*(sn*x-cs*y));
        }
        return c;
    }
};
Primitive primitive(const Json& x,double& feature){
    need(x.is_object()&&x.contains("kind"));
    const auto kind=str(x["kind"]);Primitive p;
    if(kind=="box"){
        fields(x,{"kind","center","half"});p.kind=Kind::box;p.half=vector(x["half"],.25,64);
        feature=2*std::min({p.half[0],p.half[1],p.half[2]});
    }else if(kind=="clipped_sphere"){
        fields(x,{"kind","center","radius","clip"});p.kind=Kind::sphere;
        const double radius=number(x["radius"],.25,64);p.clip=number(x["clip"],.25,64);need(p.clip<radius);
        p.half={radius,radius,radius};feature=2*p.clip;
    }else if(kind=="axis_sector"){
        fields(x,{"kind","center","half","ratio","angle"});p.kind=Kind::sector;
        p.half=vector(x["half"],.25,64);p.ratio=number(x["ratio"],.1,.9);
        const double angle=number(x["angle"],5,90),a=angle*std::acos(-1.0)/180.0,s=std::min(p.half[0],p.half[1]);
        p.half_ring=angle==90;p.sn=p.half_ring?1:std::sin(a);p.cs=p.half_ring?0:std::cos(a);
        feature=std::min({2*p.half[2],s*(1-p.ratio),2*s*p.ratio*p.sn});
    }else need(false);
    p.center=vector(x["center"],-64,64);return p;
}
// Симметричный максимум: активный префикс сортировки; не бинарная композиция.
double rounded(const Constraints& c,double width,double maximum){
    if(width==0)return maximum;
    auto sorted=c.f;
    for(std::size_t i=0;i<c.n;++i)sorted[i]-=maximum;
    // Шесть элементов максимум; фиксированное число сравнений ограничено 15.
    for(std::size_t i=1;i<c.n;++i){
        const double v=sorted[i];std::size_t j=i;
        while(j>0&&sorted[j-1]<v){sorted[j]=sorted[j-1];--j;}
        sorted[j]=v;
    }
    double sum=0,tau=0;
    for(std::size_t i=0;i<c.n;++i){
        const double next=sum+sorted[i],threshold=(next-width)/static_cast<double>(i+1);
        if(sorted[i]<=threshold)break;
        sum=next;tau=threshold;
    }
    double v=0,squares=0;
    for(std::size_t i=0;i<c.n;++i){
        const double f=c.f[i]-maximum,w=std::max(0.0,(f-tau)/width);
        v+=w*f;squares+=w*w;
    }
    return maximum+v+width/2*(1-squares);
}
struct Mask {
    bool all=true;
    Point normal{};
    double offset{},width{1};
    double value(const Point& q) const{
        if(all)return 1;
        const double u=std::clamp((dot(normal,q)-offset)/width,0.0,1.0);
        return u*u*(3-2*u);
    }
};
Mask mask(const Json& x){
    need(x.is_object()&&x.contains("kind"));
    const auto kind=str(x["kind"]);Mask m;
    if(kind=="all"){fields(x,{"kind"});return m;}
    need(kind=="halfspace");fields(x,{"kind","normal","offset","width"});
    m.all=false;m.normal=vector(x["normal"],-1,1);
    need(std::abs(std::hypot(m.normal[0],m.normal[1],m.normal[2])-1)<=1e-12);
    m.offset=number(x["offset"],-256,256);m.width=number(x["width"],.25,64);
    return m;
}
}
fgm::VolumeSampler prepare_analytic_relief(const fgm::VolumeDescriptor& d,std::string_view bytes){
    need(d.format=="analytic_relief_v1"&&!bytes.empty()&&bytes.size()<=4096&&
         !bytes.starts_with("\xEF\xBB\xBF")&&bytes.find('\0')==std::string_view::npos);
    need(sha256(bytes)==d.sha256);
    Json x;
    try{
        std::vector<std::set<std::string>> keys;
        x=Json::parse(bytes.begin(),bytes.end(),[&](int depth,Json::parse_event_t event,const Json& value){
            need(depth<=5);
            if(event==Json::parse_event_t::object_start)keys.emplace_back();
            if(event==Json::parse_event_t::key)need(!keys.empty()&&keys.back().insert(value.get<std::string>()).second);
            if(event==Json::parse_event_t::object_end)keys.pop_back();
            return true;
        });
    }catch(const Json::exception&){throw fgm::Error("E_ANALYTIC_RELIEF");}
    fields(x,{"primitive","rounding","mask","relief","feature_min"});need(x["relief"].is_null());
    double known_feature=0;const auto p=primitive(x["primitive"],known_feature);const auto m=mask(x["mask"]);
    const double feature=number(x["feature_min"],0,128);need(feature>0&&feature<=known_feature);
    fields(x["rounding"],{"width"});const double width=number(x["rounding"]["width"],0,.5);need(width<=.1*feature);
    return [p,m,width](const Point& point){
        need(std::ranges::all_of(point,[](double v){return std::isfinite(v)&&std::abs(v)<=512;}));
        const Point q{point[0]-p.center[0],point[1]-p.center[1],point[2]-p.center[2]};
        const auto c=p.constraints(q);
        const double f0=*std::max_element(c.f.begin(),c.f.begin()+static_cast<std::ptrdiff_t>(c.n));
        const double blend=m.value(q);
        if(width==0||blend==0)return f0;
        const double result=f0+blend*(rounded(c,width,f0)-f0);
        need(std::isfinite(result));return result;
    };
}
}
