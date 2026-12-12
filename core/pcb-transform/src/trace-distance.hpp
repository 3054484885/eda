// Compare nonnegative fractions without overflowing a cross product (Euclidean algorithm).
static int compareRatio(long long a,long long b,long long c,long long d){
 int sign=1;
 for(;;){
  if(a/b!=c/d)return sign*(a/b<c/d?-1:1);
  a%=b;c%=d;
  if(!a||!c)return sign*((a>0)-(c>0));
  std::swap(a,b);std::swap(c,d);sign=-sign;
 }
}
// Compare segment-to-box distance to radius. Box may degenerate to a point or segment.
static int compareTrace(Point a,Point b,Point center,Point half,long long radius){
 for(int k=0;k<2;k++){
  a[k]-=center[k];b[k]-=center[k];
  if(std::min(a[k],b[k])>half[k]+radius||std::max(a[k],b[k])< -half[k]-radius)return 1;
 }
 // After rejection, each coordinate is <= 8e8 (span) + 1e8 (half) + 4e8 (radius).
 const auto u=b[0]-a[0],v=b[1]-a[1],length=u*u+v*v,rr=radius*radius;
 const auto offset=a[0]*v-a[1]*u;
 if(std::abs(offset)<=half[0]*std::abs(v)+half[1]*std::abs(u)&&
    std::min(a[0],b[0])<=half[0]&&std::max(a[0],b[0])>=-half[0]&&
    std::min(a[1],b[1])<=half[1]&&std::max(a[1],b[1])>=-half[1])return -1;
 int result=1;
 for(auto p:{a,b}){
  const auto x=std::max(0LL,std::abs(p[0])-half[0]),y=std::max(0LL,std::abs(p[1])-half[1]);
  const auto dist=x*x+y*y;result=std::min(result,(dist>rr)-(dist<rr));
 }
 for(auto x:{-half[0],half[0]})for(auto y:{-half[1],half[1]}){
  const auto dot=(x-a[0])*u+(y-a[1])*v;
  if(dot<=0||dot>=length)continue;
  const auto cross=std::abs((x-a[0])*v-(y-a[1])*u);
  result=std::min(result,cross?compareRatio(cross,length,rr,cross):-1);
 }
 return result;
}
