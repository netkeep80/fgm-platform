#include <fgm/evaluator.hpp>

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iostream>
#include <iterator>
#include <limits>
#include <string>
#include <utility>

namespace {
using Json = nlohmann::json;
using fgm::Evaluator;
using fgm::Point;
using fgm::Sample;

void check(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

template<class Action>
void rejects(const char* code, Action action) {
  try {
    action();
  } catch (const fgm::Error& error) {
    check(error.what() == std::string(code), error.what());
    return;
  }
  throw std::runtime_error(std::string("Ожидалась ошибка ") + code);
}

Json field(Json nodes, const char* root) {
  return {{"op", "program"}, {"parameters", Json::object()},
          {"program", {{"version", "fgm-0"}, {"nodes", std::move(nodes)}, {"root", root}}}};
}

Json sphere(double radius) {
  return field(Json::array({
    {{"id", "r"}, {"op", "constant"}, {"type", "length"}, {"value", radius}},
    {{"id", "body"}, {"op", "sphere"}, {"radius", "r"}},
  }), "body");
}

Json volume_field() {
  return field(Json::array({{{"id", "body"}, {"op", "volume"}, {"source", "source"}}}), "body");
}

Json with_field(Json pkg, Json next) {
  pkg["model"]["contributions"] = Json::array({
      {{"id", "body"}, {"material", "stone"}, {"priority", 1}, {"field", std::move(next)}}});
  return pkg;
}

bool close(double left, double right) {
  return std::abs(left - right) <= 1e-12 * std::max({1.0, std::abs(left), std::abs(right)});
}

void test_panel(const std::string& bytes, const Json& pkg) {
  const auto model = Evaluator::from_package(bytes);
  const Sample hole{0.5, {}, {}};
  const Sample beam{-0.5, "metal", "beam"};
  const Sample wall{-0.5, "stone", "wall"};
  check(model.sample_local({0, 0, 0}) == hole, "Сквозной проём");
  check(model.sample_local({1, 0, 0}) == beam, "Приоритет балки");
  check(model.sample_local({1, 1, 0}) == wall, "Материал стены");
  check(model.sample_local({3, 0, 0}) == Sample{1, {}, {}}, "Внешняя точка");
  check(model.sample_local({2, 1, 0}) == Sample{0, {}, {}}, "Граница");
  auto reversed = pkg;
  auto& contributions = reversed["model"]["contributions"];
  std::swap(contributions[0], contributions[1]);
  const auto reordered = Evaluator::from_package(reversed.dump());
  for (Point point : {Point{1, 1, 0}, Point{3, 0, 0}, Point{1, 0, 0}, Point{0, 0, 0}}) {
    check(model.sample_local(point) == reordered.sample_local(point), "Порядок вкладов и запросов");
  }
  contributions[0]["priority"] = contributions[1]["priority"];
  check(Evaluator::from_package(reversed.dump()).sample_local({1, 0, 0}) == beam,
        "Разрешение равного приоритета");

  const fgm::Placement placement{{4, -7, 0.25}, {{{0, -1, 0}, {1, 0, 0}, {0, 0, 1}}}, 2};
  check(model.sample_world({4, -5, 0.25}, placement) == beam, "Поворот и масштаб C02");
  auto reflected = placement;
  reflected.rotation[2][2] = -1;
  rejects("E_SPACE_TRANSFORM", [&] { model.sample_world({}, reflected); });
  auto invalid = placement;
  invalid.scale = 0;
  rejects("E_SPACE_TRANSFORM", [&] { model.sample_world({}, invalid); });
  const auto inf = std::numeric_limits<double>::infinity();
  rejects("E_SPACE_POINT", [&] { model.sample_world({inf, 0, 0}, placement); });
  rejects("E_GEOM_VALUE", [&] { model.sample_local({inf, 0, 0}); });
}

void test_operations(const Json& pkg) {
  const auto ball = Evaluator::from_package(with_field(pkg, sphere(2)).dump());
  check(ball.sample_local({0, 0, 0}).value == -2, "Внутри сферы");
  check(ball.sample_local({2, 0, 0}).value == 0, "Граница сферы");
  check(close(ball.sample_local({1, 2, 3}).value, std::sqrt(14.0) - 2), "Снаружи сферы");
  for (const auto& [op, expected] : {std::pair{"union", -2.0}, std::pair{"intersection", 1.0},
                                    std::pair{"subtract", -1.0}}) {
    auto composed = sphere(2);
    auto& nodes = composed["program"]["nodes"];
    nodes.push_back({{"id", "offset"}, {"op", "constant"}, {"type", "vec3"}, {"value", {3, 0, 0}}});
    nodes.push_back({{"id", "right"}, {"op", "translate"}, {"field", "body"}, {"offset", "offset"}});
    nodes.push_back({{"id", "combined"}, {"op", op}, {"left", "body"}, {"right", "right"}});
    nodes.push_back({{"id", "surface"}, {"op", "material"}, {"field", "combined"}, {"kind", "metal"}});
    composed["program"]["root"] = "surface";
    const auto result = Evaluator::from_package(with_field(pkg, composed).dump()).sample_local({});
    check(result.value == expected, "Точная операция CSG");
    check(result.material == (expected < 0 ? std::optional<std::string>{"stone"} : std::nullopt),
          "Материал вклада");
  }
  const Json blend = {{"op", "smooth_union"}, {"left", sphere(1)}, {"right", sphere(1)},
                      {"width", 0.5}, {"allowed", sphere(4)}, {"protected", sphere(0.25)}};
  const auto soft = Evaluator::from_package(with_field(pkg, blend).dump());
  check(soft.sample_local({}).value == -1, "Защищённая область");
  check(soft.sample_local({1, 0, 0}).value == -0.125, "Сглаженное объединение");
  check(soft.sample_local({4, 0, 0}).value == 3, "Граница области сглаживания");
}

void test_volumes(const Json& pkg) {
  auto volume = with_field(pkg, volume_field());
  const std::string digest(64, '3');
  volume["model"]["volumes"]["source"] = {{"format", "fixture"}, {"sha256", digest}};
  const auto bytes = volume.dump();
  rejects("E_VOLUME", [&] { Evaluator::from_package(bytes); });
  int calls = 0;
  const auto model = Evaluator::from_package(bytes, [&](const fgm::VolumeDescriptor& descriptor) {
    check(descriptor.format == "fixture" && descriptor.sha256 == digest, "Дескриптор источника");
    ++calls;
    return [](const Point& p) { return p[0] - 1; };
  });
  check(calls == 1 && model.sample_local({}).value == -1, "Фиксированный источник");
  const auto broken = Evaluator::from_package(bytes, [](const auto&) {
    return [](const Point&) -> double { throw std::runtime_error("Источник недоступен"); };
  });
  rejects("E_VOLUME", [&] { broken.sample_local({}); });
  const auto nonfinite = Evaluator::from_package(bytes, [](const auto&) {
    return [](const Point&) { return std::numeric_limits<double>::infinity(); };
  });
  rejects("E_NUMERIC", [&] { nonfinite.sample_local({}); });
  auto both = volume;
  auto& program = both["model"]["contributions"][0]["field"]["program"];
  program["nodes"].push_back({{"id", "r"}, {"op", "constant"}, {"type", "length"}, {"value", 2}});
  program["nodes"].push_back({{"id", "sphere"}, {"op", "sphere"}, {"radius", "r"}});
  program["nodes"].push_back({{"id", "combined"}, {"op", "union"}, {"left", "sphere"}, {"right", "body"}});
  program["root"] = "combined";
  const auto composed = Evaluator::from_package(both.dump(), [](const auto&) {
    return [](const Point&) -> double { throw std::runtime_error("Ошибка второго операнда"); };
  });
  rejects("E_VOLUME", [&] { composed.sample_local({}); });
  volume["model"]["volumes"].clear();
  rejects("E_VOLUME", [&] { Evaluator::from_package(volume.dump()); });
}

// R2 A-micro: исследовательская фикстура фиксированного объёма.
// Не является новым форматом production или визуальной приёмкой MARS27.
double micro_height(double x, double y) {
  const double X=(x-11.375)/2, Y=(y-10.875)/2;
  if (!(X>0 && X<1 && Y>0 && Y<1)) return 0;
  double h=0;
  const auto bump=[](double t){return 16*t*t*(1-t)*(1-t);};
  for(int k=0;k<3;++k){
    const int m=2<<k;
    const double a=m*X,b=m*Y;
    const int i=static_cast<int>(a),j=static_cast<int>(b);
    const double u=a-i,v=b-j;
    h+=((i+j+k)%2?-1:1)*std::ldexp(1.0,-4-2*k)*bump(u)*(2*u-1)*bump(v);
  }
  return h;
}

double oracle_height(double x,double y){
  if(x<=11.375||x>=13.375||y<=10.875||y>=12.875)return 0;
  double h=0;
  for(int k=0;k<3;++k){
    double a=std::ldexp(x-11.375,k),b=std::ldexp(y-10.875,k);
    double i=std::floor(a),j=std::floor(b),u=2*(a-i)-1,v=2*(b-j)-1;
    double p=1-u*u,q=1-v*v;
    h+=(static_cast<int>(i+j)+k)%2?-std::ldexp(p*p*u*q*q,-4-2*k):std::ldexp(p*p*u*q*q,-4-2*k);
  }
  return h;
}

Json translated_box(Point center,Point half){
  return field(Json::array({
    {{"id","size"},{"op","constant"},{"type","vec3"},{"value",half}},
    {{"id","box"},{"op","box"},{"halfSize","size"}},
    {{"id","center"},{"op","constant"},{"type","vec3"},{"value",center}},
    {{"id","body"},{"op","translate"},{"field","box"},{"offset","center"}}
  }),"body");
}

Json plate(Point center,double clip,bool micro){
  auto result=sphere(6.75);
  auto& program=result["program"];
  auto& nodes=program["nodes"];
  nodes.push_back({{"id","center"},{"op","constant"},{"type","vec3"},{"value",center}});
  nodes.push_back({{"id","world_sphere"},{"op","translate"},{"field","body"},{"offset","center"}});
  if(micro){
    nodes.push_back({{"id","slab"},{"op","volume"},{"source","micro_slab"}});
  }else{
    nodes.push_back({{"id","half"},{"op","constant"},{"type","vec3"},{"value",{6.75,6.75,clip}}});
    nodes.push_back({{"id","box"},{"op","box"},{"halfSize","half"}});
    nodes.push_back({{"id","slab"},{"op","translate"},{"field","box"},{"offset","center"}});
  }
  nodes.push_back({{"id","clipped"},{"op","intersection"},{"left","world_sphere"},{"right","slab"}});
  program["root"]="clipped";
  return result;
}

void test_mars27_micro(const Json& pkg){
  // SHA-256 UTF-8 без завершающего перевода строки:
  // mars27_upper_plate_micro_r0:cx=12.375;cy=11.875;half=1;z=9.625;lower=4.125;amplitudes=1/16,1/64,1/256;pattern=checker_bump_v1
  const std::string digest="a1e2c6ff533f074c0909c5ddd0aff06b3a6f8447174d07aa0afb1ffeeb005478";
  auto candidate=pkg;
  candidate["generation"]={{"algorithm","mars27_micro_fixture"},{"version","0.1.0"},
    {"parameters",Json::object()},{"resources",{{"micro_slab",digest}}}};
  candidate["model"]["seed"]=digest;
  candidate["model"]["volumes"]={{"micro_slab",{{"format","micro_slab_fixture"},{"sha256",digest}}}};
  auto contribution=[](const char* id,Json geometry){
    return Json{{"id",id},{"material","stone"},{"priority",0},{"field",std::move(geometry)}};
  };
  candidate["model"]["contributions"]=Json::array({
    contribution("lower_plate",plate({12.1875,12.0625,1},1,false)),
    contribution("upper_plate",plate({12.375,11.875,6.875},2.75,true)),
    contribution("upright",translated_box({6.5,10.75,12.875},{.75,4.25,8.75})),
    contribution("stem",translated_box({12.3125,12,3.0625},{1.25,1.25,1.3125}))
  });
  const fgm::VolumeResolver resolve=[&](const fgm::VolumeDescriptor& d)->fgm::VolumeSampler{
    if(d.format!="micro_slab_fixture"||d.sha256!=digest)throw fgm::Error("E_VOLUME");
    return [](const Point& p){return std::max(4.125-p[2],p[2]-(9.625+micro_height(p[0],p[1])));};
  };
  const auto model=Evaluator::from_package(candidate.dump(),resolve);
  auto reversed=candidate;
  auto& items=reversed["model"]["contributions"];
  std::reverse(items.begin(),items.end());
  const auto replay=Evaluator::from_package(reversed.dump(),resolve);
  auto baseline=candidate;
  baseline["model"]["volumes"]=Json::object();
  baseline["model"]["contributions"][1]["field"]=plate({12.375,11.875,6.875},2.75,false);
  const auto original=Evaluator::from_package(baseline.dump());
  auto inside=[&](const Point& p){
    const auto ball=[&](Point c){return std::hypot(p[0]-c[0],p[1]-c[1],p[2]-c[2])<6.75;};
    const auto box=[&](Point c,Point h){
      return std::abs(p[0]-c[0])<h[0]&&std::abs(p[1]-c[1])<h[1]&&std::abs(p[2]-c[2])<h[2];
    };
    return (ball({12.1875,12.0625,1})&&p[2]>0&&p[2]<2)||
      (ball({12.375,11.875,6.875})&&p[2]>4.125&&p[2]<9.625+oracle_height(p[0],p[1]))||
      box({6.5,10.75,12.875},{.75,4.25,8.75})||box({12.3125,12,3.0625},{1.25,1.25,1.3125});
  };
  int raised=0,lowered=0;
  for(int i=0;i<64;++i)for(int j=0;j<64;++j){
    const double x=11.375+(i+.5)/32,y=10.875+(j+.5)/32,h=oracle_height(x,y);
    check(std::abs(h-micro_height(x,y))<1e-14,"Независимый полином рельефа");
    const Point mid{x,y,9.625+h/2};
    check(model.sample_local(mid).value<0 ? h>0 : h<0,"Изменение реального объёма");
    check((original.sample_local(mid).value<0)==(h<0),"Исходная плоскость");
    check(model.sample_local({x,y,9.625+h-1e-6}).value<0,"Внутри уточнённой поверхности");
    check(model.sample_local({x,y,9.625+h+1e-6}).value>0,"Вне уточнённой поверхности");
    check(model.sample_local({x,y,9.625+h}).value==0,"Нулевая граница");
    check(model.sample_local(mid)==replay.sample_local(mid),"Повторная загрузка и порядок вкладов");
    raised+=h>0;lowered+=h<0;
  }
  check(raised==2048&&lowered==2048,"Ненулевые подъёмы и углубления");
  for(int i=0;i<40;++i)for(int j=0;j<40;++j)for(int k=0;k<48;++k){
    const Point p{2+(i+.37)/2,2+(j+.41)/2,-1+(k+.43)/2};
    const auto value=model.sample_local(p).value;
    check((value<0)==inside(p),"Глобальная булева модель четырёх вкладов");
    check(model.sample_local(p)==replay.sample_local(p),"Глобальная воспроизводимость");
    if(p[0]<=11.375||p[0]>=13.375||p[1]<=10.875||p[1]>=12.875)
      check((value<0)==(original.sample_local(p).value<0),"Сохранение макрообласти вне квадрата");
  }
  rejects("E_VOLUME",[&]{Evaluator::from_package(candidate.dump());});
  auto bad=candidate;
  bad["model"]["volumes"]["micro_slab"]["sha256"]=std::string(64,'0');
  rejects("E_VOLUME",[&]{Evaluator::from_package(bad.dump(),resolve);});
  bad=candidate;
  bad["model"]["volumes"]["micro_slab"]["format"]="wrong";
  rejects("E_VOLUME",[&]{Evaluator::from_package(bad.dump(),resolve);});
  std::cout<<"MARS27_MICRO_CORE_PASS: 4096 local, 76800 global points, 3 negative cases\n";
}

// A4a: исследовательская геометрия осевой оболочки, не новый op FGM.
struct AxisSector {
  Point center, half;
  double ratio, angle;
};

double axis_sector_field(const AxisSector& s,const Point& p){
  const double x=(p[0]-s.center[0])/s.half[0],y=(p[1]-s.center[1])/s.half[1];
  const double r=std::hypot(x,y), scale=std::min(s.half[0],s.half[1]);
  const double theta=s.angle*std::acos(-1.0)/180.0;
  const double cut=s.angle==90?x:std::sin(theta)*x+std::cos(theta)*std::abs(y);
  return std::max({scale*(r-1),scale*(s.ratio-r),std::abs(p[2]-s.center[2])-s.half[2],scale*cut});
}

bool axis_sector_inside(const AxisSector& s,const Point& p){
  const double x=(p[0]-s.center[0])/s.half[0],y=(p[1]-s.center[1])/s.half[1];
  const double r2=x*x+y*y,angle=std::atan2(std::abs(y),-x)*180.0/std::acos(-1.0);
  return r2>s.ratio*s.ratio&&r2<1&&std::abs(p[2]-s.center[2])<s.half[2]&&angle<s.angle;
}

int axis_sector_witness(){
  const std::array<AxisSector,3> profiles{{{{11,12,13.75},{5.75,5.75,8.5},.65,52.5},{{11,11.875,13.25},{6.125,5,8.75},.66,56.25},{{0,0,0},{3,5,2},.5,90}}};
  int count=0;
  for(const auto& s:profiles){
    const double theta=s.angle*std::acos(-1.0)/180;
    for(int i=0;i<64;++i)for(int j=0;j<64;++j)for(int k=0;k<8;++k){
      const Point p{s.center[0]+s.half[0]*(-1.25+(i+.37)*2.5/64),s.center[1]+s.half[1]*(-1.25+(j+.41)*2.5/64),s.center[2]+s.half[2]*(-1.25+(k+.43)*2.5/8)};
      check((axis_sector_field(s,p)<0)==axis_sector_inside(s,p),"Полярный оракул сектора");
      ++count;
    }
    auto point=[&](double r,double a,double z){return Point{s.center[0]-s.half[0]*r*std::cos(a),s.center[1]+s.half[1]*r*std::sin(a),s.center[2]+z*s.half[2]};};
    const double mid=(1+s.ratio)/2,e=1e-6;
    for(double a:{-theta*.5,0.0,theta*.5}){
      check(std::abs(axis_sector_field(s,point(1,a,0)))<1e-12,"Внешняя граница");
      check(axis_sector_field(s,point(1-e,a,0))<0&&axis_sector_field(s,point(1+e,a,0))>0,"Стороны внешней границы");
      check(std::abs(axis_sector_field(s,point(s.ratio,a,0)))<1e-12,"Внутренняя граница");
      check(axis_sector_field(s,point(s.ratio+e,a,0))<0&&axis_sector_field(s,point(s.ratio-e,a,0))>0,"Стороны внутренней границы");
    }
    for(double sign:{-1.0,1.0}){
      check(std::abs(axis_sector_field(s,point(mid,sign*theta,0)))<1e-12,"Угловая граница");
      check(axis_sector_field(s,point(mid,sign*(theta-e),0))<0&&axis_sector_field(s,point(mid,sign*(theta+e),0))>0,"Стороны угловой границы");
      check(std::abs(axis_sector_field(s,point(mid,0,sign)))<1e-12,"Торцевая граница");
      check(axis_sector_field(s,point(mid,0,sign*(1-e)))<0&&axis_sector_field(s,point(mid,0,sign*(1+e)))>0,"Стороны торцевой границы");
    }
    check(axis_sector_field(s,s.center)>0,"Полая ось");
  }
  return count;
}

void test_mars27_sector(const Json& pkg){
  // SHA-256 UTF-8 без перевода строки:
  // fgm_axis_sector_fixture/1;center=11,12,13.75;half=5.75,5.75,8.5;inner_ratio=0.65;half_angle_deg=52.5
  const std::string digest="42a67a7d1d4ad54a2bb16232ef4f8ab9ccec78cc2ecd6f49e13f2be2022189cb";
  const AxisSector sector{{11,12,13.75},{5.75,5.75,8.5},.65,52.5};
  auto candidate=pkg;
  candidate["generation"]={{"algorithm","mars27_sector_fixture"},{"version","0.1.0"},
    {"parameters",Json::object()},{"resources",{{"source",digest}}}};
  candidate["model"]["seed"]=digest;
  candidate["model"]["volumes"]={{"source",{{"format","axis_sector_fixture"},{"sha256",digest}}}};
  auto contribution=[](const char* id,Json geometry){
    return Json{{"id",id},{"material","stone"},{"priority",0},{"field",std::move(geometry)}};
  };
  candidate["model"]["contributions"]=Json::array({
    contribution("lower_plate",plate({12.1875,11.6875,.875},1,false)),
    contribution("upper_plate",plate({12.125,11.875,6.75},2.625,false)),
    contribution("upright",volume_field()),
    contribution("stem",translated_box({12.3125,12,3.0625},{1.25,1.25,1.3125}))
  });
  const fgm::VolumeResolver resolve=[&](const fgm::VolumeDescriptor& d)->fgm::VolumeSampler{
    if(d.format!="axis_sector_fixture"||d.sha256!=digest)throw fgm::Error("E_VOLUME");
    return [sector](const Point& p){return axis_sector_field(sector,p);};
  };
  const auto model=Evaluator::from_package(candidate.dump(),resolve);
  auto reversed=candidate;
  auto& items=reversed["model"]["contributions"];
  std::reverse(items.begin(),items.end());
  const auto replay=Evaluator::from_package(reversed.dump(),resolve);
  auto inside=[&](const Point& p){
    const auto ball=[&](Point c,double h){
      const double x=p[0]-c[0],y=p[1]-c[1],z=p[2]-c[2];
      return x*x+y*y+z*z<6.75*6.75&&std::abs(z)<h;
    };
    return ball({12.1875,11.6875,.875},1)||ball({12.125,11.875,6.75},2.625)||
      axis_sector_inside(sector,p)||(std::abs(p[0]-12.3125)<1.25&&
      std::abs(p[1]-12)<1.25&&std::abs(p[2]-3.0625)<1.3125);
  };
  const int count=axis_sector_witness();
  check(count==98304,"Размер корпуса полярного оракула");
  for(int i=0;i<40;++i)for(int j=0;j<40;++j)for(int k=0;k<48;++k){
    const Point p{2+(i+.37)/2,2+(j+.41)/2,-1+(k+.43)/2};
    const auto value=model.sample_local(p);
    check((value.value<0)==inside(p),"Глобальная модель сиденья");
    check(value==replay.sample_local(p),"Независимость порядка вкладов");
  }
  check(model.sample_local({11-5.75*.8,12,18}).value<0,"Вещество спинки");
  check(model.sample_local({11,12,18}).value>0,"Полость спинки");
  rejects("E_VOLUME",[&]{Evaluator::from_package(candidate.dump());});
  auto bad=candidate;
  bad["model"]["volumes"]["source"]["sha256"]=std::string(64,'0');
  rejects("E_VOLUME",[&]{Evaluator::from_package(bad.dump(),resolve);});
  bad=candidate;
  bad["model"]["volumes"]["source"]["format"]="wrong";
  rejects("E_VOLUME",[&]{Evaluator::from_package(bad.dump(),resolve);});
  std::cout<<"MARS27_AXIS_SECTOR_CORE_PASS: "<<count<<" polar, 76800 global points, 3 negative cases\n";
}

void test_invalid(const Json& pkg) {
  for (const std::string bytes : {"{,}", "{\"a\":1,\"\\u0061\":2}", "\xEF\xBB\xBF{}", "\xC0\xAF"}) {
    rejects("E_JSON", [&] { Evaluator::from_package(bytes); });
  }
  const auto nul = pkg.dump() + std::string("\0x", 2);
  rejects("E_JSON", [&] { Evaluator::from_package(nul); });
  auto changed = pkg;
  changed["interpreter"] = "fgm-0/2";
  rejects("E_PACKAGE_VERSION", [&] { Evaluator::from_package(changed.dump()); });
  changed = pkg;
  changed["camera"] = Json::object();
  rejects("E_PACKAGE", [&] { Evaluator::from_package(changed.dump()); });
  changed = pkg;
  changed["model"]["contributions"][0]["priority"] = 9007199254740992LL;
  rejects("E_CONTRIBUTION", [&] { Evaluator::from_package(changed.dump()); });
  changed = pkg;
  auto& nodes = changed["model"]["contributions"][0]["field"]["program"]["nodes"];
  nodes.push_back({{"id", "unused"}, {"op", "unknown"}});
  rejects("E_OPERATION", [&] { Evaluator::from_package(changed.dump()); });
  nodes.back() = {{"id", "unused"}, {"op", "union"}, {"left", "missing"}, {"right", "beam"}};
  rejects("E_REFERENCE", [&] { Evaluator::from_package(changed.dump()); });
  nodes.back() = {{"id", "unused"}, {"op", "sphere"}, {"radius", "extent"}};
  rejects("E_TYPE", [&] { Evaluator::from_package(changed.dump()); });

  // Повторное использование узлов не разворачивает граф при загрузке.
  auto shared = sphere(2);
  auto& program = shared["program"];
  auto previous = std::string("body");
  for (int index = 0; index < 40; ++index) {
    const auto id = "n" + std::to_string(index);
    program["nodes"].push_back({{"id", id}, {"op", "union"}, {"left", previous}, {"right", previous}});
    previous = id;
  }
  // Корень прежний. Остальные узлы всё равно проходят проверку.
  check(Evaluator::from_package(with_field(pkg, shared).dump()).sample_local({}).value == -2,
        "Подготовка общего графа");
}

}  // namespace

int main(int argc, char** argv) {
  try {
    check(argc == 2, "Требуется путь к фикстуре C04");
    std::ifstream file(argv[1], std::ios::binary);
    check(file.is_open(), "Не удалось открыть фикстуру");
    std::string bytes(std::istreambuf_iterator<char>{file}, {});
    const auto pkg = Json::parse(bytes);
    test_panel(bytes, pkg);
    test_operations(pkg);
    test_volumes(pkg);
    test_mars27_micro(pkg);
    test_mars27_sector(pkg);
    test_invalid(pkg);
    std::cout << "FGM C05: проверки пакета, выборки и диагностики пройдены\n";
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
