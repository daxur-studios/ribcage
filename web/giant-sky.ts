// The far view shades one sphere. Only the nearby camera marches a cloud
// volume. Distances there are kilometres, except for the probe close-up.
import { approach, focal, release } from './giant-camera.ts';
import { decks, radiusM, storms, type FlightPoint } from '../src/giant-descent.ts';

const vertex = `#version 300 es
void main(){
  vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  gl_Position=vec4(p,0,1);
}`;

const fragment = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler3D field;
uniform vec2 size;
uniform vec3 camera;
uniform vec2 drift[3];
uniform vec4 eye[${storms.length}];
uniform float spin[${storms.length}];
uniform float date,clockS,zoom,yaw,pitch;
uniform float volume,probe;
uniform bool aurora,rays,clouds;
uniform int steps;
out vec4 colour;
const vec3 sun=vec3(.56,.34,-.757);
mat2 turn(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
float hash(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}
float n(vec3 p){return textureLod(field,p/64.,0.).r;}
float fb(vec3 p){
  return .55*n(p)+.26*n(p*2.07)+.13*n(p*4.19)+.06*n(p*8.49);
}
// Sample a storm's own cloud layers in its moving east/north frame.
// The last noise coordinate changes fastest across the flow, stretching
// cloud wisps along arcs without winding the planet's belts into a spiral.
vec4 stormCloud(vec2 local,float angle,int id){
  float d=length(local);
  vec2 flow=turn(angle*(1.-.65*d*d))*local;
  float seed=float(id)*13.71;
  vec3 cell=vec3(flow*3.5,seed);
  float eddy=fb(cell);
  float edge=d+.22*(eddy-.5)+.075*(fb(cell*3.1)-.5);
  vec3 v=vec3(flow*4.,edge*12.+seed);
  v+=1.2*(vec3(n(v),n(v.yzx),n(v.zxy))-.5);
  float wisp=fb(v);
  float veil=fb(v*2.8+1.6*wisp);
  float billow=.26*eddy+.42*wisp+.32*veil;
  float streak=smoothstep(.58,.69,veil+.21*(wisp-.5));
  vec3 cream=mix(vec3(.46,.28,.2),vec3(1.18,1.06,.9),smoothstep(.27,.68,billow));
  vec3 rust=mix(vec3(.46,.11,.056),vec3(1.13,.56,.28),smoothstep(.23,.76,billow));
  float heart=1.-smoothstep(.32,.72,edge+.36*(wisp-.5));
  vec3 centre=id==0?rust:mix(cream,vec3(.97,.93,.84),.53);
  float cover=(1.-smoothstep(.53,.96,edge+.38*(veil-.5)))*(1.-smoothstep(.8,1.,d));
  vec3 tint=mix(cream,centre,heart)*(.65+.7*veil);
  return vec4(mix(tint,vec3(1.16,1.,.79),streak*(.53-.29*heart)),cover);
}
vec3 planet(vec3 p){
  float lat=p.y;
  vec4 storm=vec4(0.);
  vec3 offset=vec3(0.);
  for(int i=0;i<${storms.length};i++){
    vec3 c=eye[i].xyz;
    float radius=eye[i].w;
    vec3 q=(p-c)/radius;
    if(dot(q,q)<1.){
      vec3 east=normalize(vec3(c.z,0.,-c.x));
      vec3 north=cross(c,east);
      vec2 local=vec2(dot(q,east),dot(q,north));
      local.y*=i==0?1.58:1.18+.26*sin(float(i));
      float d=length(local);
      if(d<1.){
        vec4 cloud=stormCloud(local,spin[i],i);
        if(cloud.a>storm.a)storm=cloud;
        // Sample nearer the midline to bow the passing belts around the oval.
        offset-=north*radius*local.y*.41*(1.-smoothstep(.48,1.,d));
      }
    }
  }
  p=normalize(p+offset);
  p.xz=turn(date*100./${radiusM}.0*cos(18.84956*lat))*p.xz;
  // Fold long, fine ribbons into the boundaries of the broad belts.
  vec3 v=p*vec3(9.,24.,9.);
  for(int i=0;i<4;i++){
    float a=fb(v);
    v+=1.65*(vec3(n(v.yzx),a,n(v.zxy))-.5);
    v*=1.69;
  }
  float lace=fb(v*.77);
  float y=v.y*.1226;
  float stripe=.5+.21*sin(y*1.42)+.13*sin(y*3.6+1.)+.08*sin(y*11.)+.08*sin(y*22.)+.44*(lace-.5);
  vec3 gas=mix(vec3(.195,.086,.072),vec3(.84,.46,.23),smoothstep(.06,.45,stripe));
  gas=mix(gas,vec3(1.12,.96,.74),smoothstep(.4,.73,stripe));
  gas=mix(gas,vec3(.69,.78,.79),smoothstep(.74,.98,stripe));
  return mix(gas*(.68+.55*lace),storm.rgb,storm.a);
}
// A wind-carried clearing on the northern flank. The same edge controls
// the distant ice cover, nearby density and shadows. Coordinates in km,
// east and south, relative to the advected entry column.
float ice(vec2 q){
  // A broken arc of warmer air erodes the deck. Taper both ends so
  // the opening doesn't continue as a stripe across the planet.
  float across=q.y+.55*q.x-.012*q.x*q.x-1.;
  float rim=abs(across)+.003*q.x*q.x;
  if(rim>23.)return 1.;
  rim+=14.*(n(vec3(q*.056,7.))-.5)+6.*(n(vec3(q*.18,5.))-.5)
      +3.*(n(vec3(q*.44,3.))-.5);
  return smoothstep(1.5,12.,rim);
}

// Keep the finer eddies in kilometre coordinates. Feeding the largest
// warps back into every octave magnifies texture quantisation on approach.
vec3 flank(vec3 base,vec2 q,float span){
  vec3 p=vec3(q*.00072,9.3);
  float cloud=0.;
  float weight=0.;
  for(int i=0;i<6;i++){
    float w=1.-smoothstep(80.,460.,span*.00072*pow(3.3,float(i)));
    if(w==0.)break;
    vec3 warp=vec3(n(p.yzx),n(p.zxy),n(p))-.5;
    vec3 v=p*2.+1.55*warp;
    cloud+=w*(fb(v)-.5);
    weight+=w*w;
    p=3.3*p+vec3(3.,7.,1.);
  }
  float billow=cloud/sqrt(max(1.,weight));
  vec3 rust=mix(base*.64,vec3(1.05,.59,.32),smoothstep(-.19,.17,billow));
  vec3 frost=mix(vec3(.48,.36,.36),vec3(1.13,.98,.8),smoothstep(-.17,.21,billow));
  vec3 col=mix(rust,frost,smoothstep(-.1,.18,billow));
  if(span<2400.){
    vec3 v=vec3(q*.225,0.);
    v+=.54*(n(v*.71)-.5);
    float peaks=.46*n(v)+.27*n(v*2.22)+.27*n(v*4.83);
    vec3 rolls=mix(vec3(.53,.42,.43),vec3(1.1,.94,.8),peaks+.9*billow);
    vec3 amber=vec3(1.1,.75,.42)+.35*billow;
    col=mix(col,mix(amber,rolls,ice(q)),1.-smoothstep(180.,2400.,span));
  }
  return mix(base,col,1.-smoothstep(2000.,26000.,span));
}
vec3 globe(vec2 uv){
  vec2 xy=uv/zoom;
  float r=length(xy);
  float z=sqrt(max(0.,1.-r*r));
  vec3 p=vec3(xy,z);
  const vec3 light=vec3(.796,.32,.514);
  float mu=dot(p,light);
  float star=hash(floor(gl_FragCoord.xy));
  vec3 col=vec3(.012,.023,.056)+smoothstep(.9987,1.,star)*vec3(.8,.81,.91);
  col+=vec3(.16,.45,.84)*exp(-max(0.,r-1.)*108.)*max(.06,mu);
  if(r<1.){
    p.yz=turn(-pitch)*p.yz;
    p.xz=turn(-yaw)*p.xz;
    vec3 surface=planet(p);
    float span=${radiusM/1000}.0/zoom;
    if(span<26000.)surface=flank(surface,p.xy*vec2(1.,-1.)*${radiusM/1000}.0-drift[0],span);
    col=surface*(.06+1.03*pow(max(mu,0.),.58))*pow(z,.23);
    col+=vec3(.41,.68,.91)*pow(1.-z,3.)*max(.12,mu);
    col+=vec3(.04,.075,.115)*smoothstep(-.4,.3,mu);
  }
  // Trace only the narrow emitting shell above the two polar ovals.
  if(aurora && r<1.066 && abs(xy.y)>.84-abs(pitch)){
    float top=sqrt(max(0.,1.136-r*r));
    float span=r<1.?top-z:2.*top;
    for(int i=0;i<20;i++){
      vec3 q=vec3(xy,top-span*(float(i)+.5)/20.);
      q.yz=turn(-pitch)*q.yz;
      q.xz=turn(-yaw-(clockS+${release-approach}.0)*.12)*q.xz;
      float h=(length(q)-1.)*15.3;
      vec3 a=normalize(q);
      float line=abs(a.y)-.895+.09*(fb(a*8.)-.5);
      float glow=exp(-abs(line)*134.)*smoothstep(.0,.12,h)*(1.-smoothstep(.25,1.,h));
      col+=mix(vec3(.08,1.,.81),vec3(.46,.12,1.),h)*glow*(.18+n(a*83.))*span*3.1;
    }
  }
  return col;
}

// Three separately transported cloud decks. The large billows, edge
// erosion, shadow and shaft samples share one repeating noise texture.
float density(vec3 p, bool detail){
  int i=p.y>12.?0:(p.y< -12.?2:1);
  const float height[3]=float[3](${decks.map(h=>h.toFixed(1)).join(',')});
  float h=(p.y-height[i])/(i==2?10.:7.);
  if(abs(h)>1.)return 0.;
  vec3 v=vec3((p.xz-drift[i])*.225,h*2.2+float(i)*17.);
  v+=.54*(n(v*.71)-.5);
  float f=n(v)*.46+n(2.22*v)*.27;
  if(detail)f+=.15*n(4.83*v)+.08*n(11.*v)+.04*n(22.*v);
  else f+=.135;
  if(i==0)f+=.052-.36*(1.-ice(p.xz-drift[0]));
  return smoothstep(.414,.69,f-.255*h*h)*(1.-smoothstep(.68,1.,abs(h)));
}
vec3 sky(vec3 rd,vec2 uv){
  float day=smoothstep(-46.,32.,camera.y);
  float g=max(dot(rd,sun),0.);
  vec3 tint=mix(vec3(.46,.64,.98),vec3(1.,.67,.35),smoothstep(-25.,7.,camera.y));
  vec3 horizon=mix(vec3(.094,.145,.258),vec3(.93,.64,.42),day);
  vec3 zenith=mix(vec3(.048,.066,.123),vec3(.076,.19,.34),day);
  vec3 bg=mix(horizon,zenith,smoothstep(.0,.79,rd.y));
  bg+=day*(.49*pow(g,16.)+.82*pow(g,170.)+2.*pow(g,1800.))*vec3(1.,.86,.62);
  if(!clouds)return bg;
  float jitter=hash(gl_FragCoord.xy);
  float through=1.;
  vec3 sum=vec3(0.);
  // Internal sheet lightning, a soft local pulse in the deep deck.
  float pulse=exp(-pow(abs(clockS-25.9)*4.,2.))+.86*exp(-pow(abs(clockS-28.65)*3.,2.));
  vec3 bolt=vec3(clockS<27.?6.:-4.,-26.,-19.);
  // Skip vacuum on the way in. Measure step size from the top of the
  // atmosphere so the same deck stays resolved hundreds of km away.
  float start=max(camera.y-39.,0.)/max(.001,-rd.y);
  // Concentrate samples around the ice deck when looking down from above.
  float above=smoothstep(30.,39.,camera.y)*smoothstep(.05,.45,-rd.y);
  float rate=mix(4.54,3.1,above);
  float scale=mix(1.7,5.9,above);
  for(int i=0;i<72;i++){
    if(i>=steps || through<.018)break;
    float t=(float(i)+jitter)/float(steps);
    float d=scale*(exp(rate*t)-1.);
    float ds=(d+scale)*rate/float(steps);
    vec3 p=camera+rd*(start+d);
    if(p.y>39. && rd.y>0.)break;
    if(p.y< -50. && rd.y<0.)break;
    float rho=density(p,true);
    float shade=1.;
    if(rho>.001 || rays){
      float block=density(p+sun*.46,false)+density(p+sun*1.7,false)+density(p+sun*4.3,false)+density(p+sun*9.2,false);
      shade=exp(-2.15*block);
    }
    float haze=(.012+.008*(1.-day))*(1.-smoothstep(29.,39.,p.y));
    float alpha=1.-exp(-ds*(rho*.6+haze));
    float glow=pow(g,9.);
    vec3 ambient=mix(vec3(.046,.056,.101),vec3(.29,.26,.31),day);
    vec3 lit=ambient+shade*tint*(.45+day*.66+.68*glow);
    vec3 fog=horizon*(.4+.36*day);
    // Project the upper deck along the light direction into the haze.
    if(rays){
      if(p.y<22. && p.y> -30.){
        float roof=p.y> -1.?24.:1.;
        shade*=exp(-9.*density(p+sun*((roof-p.y)/sun.y),false));
      }
      fog+=tint*shade*(.34+3.5*glow);
    }
    vec3 flash=vec3(.54,.72,1.)*pulse*5.*exp(-.24*length(p-bolt));
    sum+=through*alpha*(mix(fog,lit,rho/(rho+haze+.0001))+flash);
    through*=1.-alpha;
  }
  vec3 radiance=sum+through*bg;
  return (1.-exp(-1.45*radiance))*mix(vec3(.77,.84,.98),vec3(1.15,1.13,1.09),day);
}

// Camera-relative cutaway of the payload. A ribbed capsule, ablative
// shield, collar and antenna. This mesh substitute never applies forces.
float drum(vec3 p,float y,float r,float h){
  return max(length(p.xz)-r,abs(p.y-y)-h);
}
float hull(vec3 p){
  float r=length(p.xz);
  float shield=max(abs(p.y+.38-.32*r*r)-.07,r-1.);
  float body=max(r-(.67-.53*p.y),abs(p.y-.21)-.31);
  float cap=drum(p,.57,.39,.09);
  return min(min(min(shield,body),cap),min(drum(p,.9,.016,.32),drum(p,1.21,.052,.04)));
}
vec3 payload(vec2 uv,vec3 bg){
  if(probe<=.001)return bg;
  vec2 q=uv*(9./probe)+vec2(min(.128,.16*size.x/size.y),.032)*9.;
  if(length(q)>1.55)return bg;
  vec3 p=vec3(q,2.);
  vec3 rd=vec3(0.,0.,-1.);
  mat2 a=turn(-.32+.13*sin(clockS*.72));
  mat2 b=turn(.16+.08*sin(clockS*.53));
  p.xy=b*p.xy;rd.xy=b*rd.xy;p.yz=a*p.yz;rd.yz=a*rd.yz;
  for(int i=0;i<64;i++){
    float d=hull(p);
    if(d<.001){
      vec2 e=vec2(.002,0.);
      vec3 normal=normalize(vec3(hull(p+e.xyy),hull(p+e.yxy),hull(p+e.yyx))-d);
      float angle=atan(p.x,p.z)+clockS*.17;
      float seams=step(.085,fract(angle*3.18));
      float foil=fb(p*30.+angle);
      vec3 base=vec3(.79,.45,.113)*(.5+foil)*(.33+.67*seams);
      if(p.y< -.1 || length(p.xz)>.73)base=vec3(.126,.112,.12)*(.56+.44*seams);
      if(p.y>.51 || abs(p.y-.07)<.04 || abs(p.y-.39)<.027)base=vec3(.64,.69,.76);
      if(p.y>.62)base=vec3(.22,.25,.29);
      vec3 light=normalize(vec3(.67,.63,.24)); light.yz=a*light.yz;
      float edge=pow(1.-max(0.,dot(normal,-rd)),3.);
      float spec=pow(max(0.,dot(normal,normalize(light-rd))),22.);
      vec3 c=base*(.48+max(0.,dot(light,normal)))+vec3(1.,.78,.47)*(.44*edge+spec);
      if(abs(p.y-.22)<.042 && fract(angle*.95)<.18)c=vec3(.14,1.,1.);
      return mix(c,bg,.05);
    }
    p+=rd*d*.64;
    if(p.z< -1.4)break;
  }
  return bg;
}
void main(){
  vec2 uv=(gl_FragCoord.xy-.5*size)/size.y;
  vec3 c=vec3(0.);
  if(volume<1.)c=globe(uv);
  if(volume>0.){
    vec3 rd=normalize(vec3(uv,-${focal}));
    rd.yz=turn(pitch-1.570796327)*rd.yz;
    rd.xz=turn(yaw)*rd.xz;
    c=mix(c,payload(uv,sky(rd,uv)),volume);
  }
  colour=vec4(clamp(c,0.,1.),1.);
}`;

export function giantSky(canvas: HTMLCanvasElement){
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false});
  if(!gl)throw Error('WebGL 2 is required for the cloud experiment');
  const program=gl.createProgram()!;
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const){
    const shader=gl.createShader(type)!;
    gl.shaderSource(shader,source);
    gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader)!);
    gl.attachShader(program,shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)!);
  gl.useProgram(program);
  const loc=(key:string)=>gl.getUniformLocation(program,key);
  const noise=new Uint8Array(64**3);
  let seed=73;
  for(let i=0;i<noise.length;i++){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    noise[i]=seed>>>24;
  }
  gl.bindTexture(gl.TEXTURE_3D,gl.createTexture());
  gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,64,64,64,0,gl.RED,gl.UNSIGNED_BYTE,noise);
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  return (view:{volume:number; probe:number; date:number; clockS:number; zoom:number; yaw:number; pitch:number;
    rays:boolean; aurora:boolean; clouds:boolean; steps:number},point:FlightPoint)=>{
    const {width,height}=canvas;
    gl.viewport(0,0,width,height);
    gl.uniform2f(loc('size'),width,height);
    for(const [key,value] of Object.entries(view)){
      if(typeof value==='boolean'||key==='steps')gl.uniform1i(loc(key),+value);
      else gl.uniform1f(loc(key),value);
    }
    gl.uniform3fv(loc('camera'),point.km);
    gl.uniform2fv(loc('drift'),point.cloudKm.flat());
    if(view.volume<1){
      gl.uniform4fv(loc('eye'),storms.flatMap(s=>{
        const lon=s.longitude+s.drift*view.date, c=Math.cos(s.latitude);
        return [c*Math.sin(lon),Math.sin(s.latitude),c*Math.cos(lon),2*Math.sin(s.radius/2)];
      }));
      gl.uniform1fv(loc('spin'),storms.map(s=>-s.swirlMS*view.date/(radiusM*s.radius)));
    }
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
}
