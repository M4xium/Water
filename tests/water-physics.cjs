// Run with node tests/water-physics.cjs. Uses the standalone application's
// actual solver with a fixed clock and no browser or graphics dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.resolve(__dirname, '..', 'water.html'), 'utf8');
const src = html.split('<script>')[1].split('</script>')[0];
const controls = {depth:{value:38}, wind:{value:48}, push:{value:1.65}, damping:{value:1}};
// Keep the random draws repeatable without changing Math.random in the app.
let seed=8322;
const math=Object.create(Math);
math.random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
const make = new Function('byId','Math',
  src.slice(src.indexOf('const PI ='),src.indexOf('const gl ='))+
  src.slice(src.indexOf('const METRES'),src.indexOf('const preamble'))+
  'const water=new Water(); return {tank,STEP,G,DX,unit,turn,inverse,depthSetting,water,air,spray,foam,WaterSynth,sound,AIR_LIMIT,METRES,MM};'
);
const {tank,STEP,G,DX,unit,turn,inverse,depthSetting,water,air,spray,foam,WaterSynth,sound,AIR_LIMIT,METRES,MM}=make(id=>controls[id],math);

function state() {
  let volume=0, height=0, square=0, area=0, y=0;
  const up=turn(inverse(tank.q),[0,1,0]);
  for(const i of tank.cells) {
    const f=tank.phi[i];
    const fraction=Math.max(0,Math.min(1,.5-f));
    volume+=fraction;
    const elevation=up[0]*tank.loc[0][i]+up[1]*tank.loc[1][i]+up[2]*tank.loc[2][i];
    y+=fraction*elevation;
    if(fraction>0 && fraction<1) {
      const h=elevation-DX*f;
      height+=h;
      square+=h*h;
      ++area;
    }
  }
  assert.ok(Math.abs(volume/(G**3)-controls.depth.value/100)<.0001,'fill fraction drifted');
  return {center:y/volume,spread:Math.sqrt(Math.max(0,square/area-(height/area)**2))};
}
function advance(n) {
  for(let j=0;j<n;++j) {
    tank.step(STEP);
    if(j%40===0) state();
  }
  return state();
}
// The default pool should slosh at the fundamental finite-depth frequency.
// Measure successive crossings of the actual liquid's first moment.
const width=2*METRES, depth=depthSetting()*METRES;
assert.ok(Math.abs(width*width*depth-12.452)<.001);
const k=Math.PI/width;
const period=2*Math.PI/Math.sqrt(9.81*k*Math.tanh(k*depth));
let previous=0, crossings=[], variance=0;
for(let i=0;i<water.surface.length;i+=4) variance+=(water.surface[i]*METRES)**2;
const rms=Math.sqrt(4*variance/water.surface.length);
assert.ok(rms>.005 && rms<.016,'ambient ripples out of scale');
for(let j=0;j<440 && crossings.length<2;++j) {
  tank.step(STEP);
  let moment=0;
  for(const i of tank.cells) moment+=tank.loc[0][i]*Math.max(0,Math.min(1,.5-tank.phi[i]));
  if(previous>0 && moment<=0) crossings.push(STEP*j);
  previous=moment;
}
const measured=crossings[1]-crossings[0];
assert.ok(Math.abs(measured-period)<.08*period,'bulk slosh out of scale');
console.log('Pool',width,'m across,',depth,'m deep. Slosh',measured.toFixed(2),'s, ripples',(rms*1000).toFixed(1),'mm RMS');
for(const fill of [80,15,38]) {
  controls.depth.value=fill;
  tank.fill=depthSetting();
  tank.moveSurface(0);
  state();
}
for(const [axis,angle] of [[[0,0,1],30], [[1,0,0],90], [[0,0,1],180], [[.32,.15,1],122]]) {
  tank.reset();
  tank.tilt(unit(axis),angle*Math.PI/180);
  const moving=advance(55);
  const rest=advance(720);
  assert.ok(rest.center<-.51,'liquid did not reach the bottom in world coordinates');
  assert.ok(rest.spread<.045,'surface did not return to horizontal');
  assert.ok(moving.spread>rest.spread,'missing transient wave');
  console.log(angle+' degrees, resting center',rest.center.toFixed(3),'surface deviation',rest.spread.toFixed(4));
}
controls.depth.value=15;
controls.wind.value=100;
tank.reset();
water.reset();
for(let i=0;i<20;++i) {
  tank.tilt(unit([.7,i%2,1]),i%2 ? -.85 : .93);
  tank.surge([Math.sin(i),0,Math.cos(i)]);
  water.disturb(Math.sin(i),Math.cos(i),.056,.164);
  water.update(.06);
  assert.ok(water.surface.every(Number.isFinite),'invalid wave');
  advance(13);
}
const final=advance(810);
assert.ok(final.center<-.70,'liquid failed to settle after repeated impulses');

// Render the same stereo signal that is sent to the AudioWorklet. Accumulate
// a 200 ms window so a single bright droplet cannot dominate the comparison.
const rate=48000;
const left=new Float32Array(Math.round(2*STEP*rate)),right=new Float32Array(left.length);
const synth=sound.synth=new WaterSynth(rate);
let audio;
function listen() {
  sound.active=true;
  audio={blocks:[],peak:0,quietest:Infinity,samplePeak:0,frames:0,foam:0};
  return audio;
}
function measureAudio() {
  sound.measure([1,0,0]);
  if(sound.stepCount%2) return;
  synth.render(left,right);
  let sum=0;
  for(let i=0;i<left.length;++i) {
    assert.ok(Math.abs(left[i])<1 && Math.abs(right[i])<1,'invalid or clipped signal');
    audio.samplePeak=Math.max(audio.samplePeak,Math.abs(left[i]),Math.abs(right[i]));
    sum+=left[i]**2+right[i]**2;
  }
  audio.blocks.push(sum/(2*left.length));
  if(audio.blocks.length>9) audio.blocks.shift();
  const level=Math.sqrt(audio.blocks.reduce((a,b)=>a+b,0)/9);
  audio.peak=Math.max(audio.peak,level);
  if(++audio.frames>20) audio.quietest=Math.min(audio.quietest,level);
  audio.foam=Math.max(audio.foam,foam.parcels.length);
}
function resetAll() {
  controls.depth.value=38;
  controls.wind.value=48;
  controls.push.value=1.65;
  controls.damping.value=1;
  tank.reset();
  water.reset();
  air.reset();
  spray.reset();
  sound.active=false;
  sound.clear();
  audio=null;
}
function sheetProfile() {
  let high=0,visible=0,nearCenter=0;
  for(let i=0;i<4*spray.count;i+=4) {
    const [x,y,z]=spray.sheet.subarray(i,i+3);
    const height=tank.distance(x,y,z)*METRES;
    high=Math.max(high,height);
    if(height>.04) ++visible;
    if(height>.08 && Math.hypot(x,z)*METRES<.09) ++nearCenter;
  }
  return {high,visible,nearCenter};
}
function checkSprayBounds() {
  assert.ok(4*spray.count<=spray.sheet.length);
  for(let i=0;i<4*spray.count;i+=4) {
    assert.ok(Math.max(Math.abs(spray.sheet[i]),Math.abs(spray.sheet[i+1]),Math.abs(spray.sheet[i+2]))<=1,
      'splash escaped the moving box');
    assert.ok(spray.sheet[i+3]>0,'invalid thickness');
    assert.ok(spray.mass[i/4]>0,'invalid parcel mass');
  }
  for(const d of spray.drops) assert.ok(d.p.every(t=>Math.abs(t)<=1),'spray escaped the tank');
}
function coupled(n,beforeStep) {
  for(let j=0;j<n;++j) {
    if(beforeStep) beforeStep(j);
    const before=tank.q;
    tank.step(STEP);
    spray.step(STEP,before);
    air.step(STEP);
    if(audio) measureAudio();
    if(j%2===1) water.update(2*STEP);
    assert.ok(air.count<=AIR_LIMIT,'particle budget exceeded');
    if(j%15===0) {
      state();
      for(let k=0;k<3*air.count;++k) assert.ok(Math.abs(air.pos[k])<=1,'air escaped the tank');
      checkSprayBounds();
    }
  }
  air.prepare();
  assert.equal(air.beads+air.clouds,air.count);
  assert.ok(air.points.subarray(0,4*air.count).every(Number.isFinite),'invalid bubble vertices');
}
resetAll();
const calm=listen();
coupled(180);
assert.ok(calm.quietest>.002 && calm.peak<.018,'ambient water should stay quiet and audible');
assert.equal(calm.foam,0,'calm water created foam');
assert.equal(air.count,0,'calm water foamed spontaneously');
assert.equal(spray.count+spray.drops.length,0,'calm water splashed spontaneously');
// A sheet that meets an upright wall should slide down it. A returning
// parcel must deliver momentum and launch a ripple when it reaches water.
resetAll();
spray.parcel([.998,.13,0],[.82,-.4,0],1,.009);
spray.step(STEP,tank.q);
assert.equal(spray.count,1);
assert.ok(spray.sheet[0]<1 && spray.motion[0]<=0 && spray.motion[1]<-.4,'wall failed to redirect a sheet');
spray.land(0,-.24,0,0,-1.6,0,.12);
spray.reintegrate(inverse(tank.q));
assert.ok(tank.vel[1].some(x=>x<-.005),'returning water did not change the flow');
assert.ok(water.a.some(x=>x!==0),'returning water did not disturb the surface');
assert.ok(foam.parcels.length>0,'splash return left no foam');
// Hold the liquid at rest to isolate size-dependent buoyancy and surfacing.
resetAll();
air.seed(.04,-.41,0,0,0,0,.55*MM,false);
air.seed(-.04,-.41,0,0,0,0,2.4*MM,false);
for(let j=0;j<48;++j) air.step(STEP);
assert.ok(air.pos[1]>-.41 && air.pos[4]>air.pos[1]+.04,'large bubble should rise faster');
for(let j=0;j<42;++j) air.step(STEP);
assert.equal(air.froth[1],1,'rising bubble never reached the surface');
assert.equal(air.froth[0],0,'small bubble surfaced too early');
air.prepare();
assert.ok(air.density.some((v,i)=>i%2===0 && v>0),'missing foam density');
assert.ok(air.density.some((v,i)=>i%2===1 && v>0),'missing microbubble density');
// A sealed pocket should generate a plume once, not every time it is scanned.
resetAll();
const cell=tank.cells.find(i=>tank.phi[i]<-4 && tank.loc.every(a=>Math.abs(a[i])<.7));
assert.ok(cell);
tank.phi[cell]=.2;
air.cavities([0,1,0]);
const first=air.count;
assert.ok(first>1);
air.cavities([0,1,0]);
assert.equal(air.count,first,'a persistent pocket was emitted twice');
// At minimum ripple strength a quiet floor remains, without generating
// artificial impacts in the simulation.
resetAll();
controls.wind.value=0;
water.reset();
const still=listen();
coupled(108);
assert.ok(still.quietest>.001 && still.peak<calm.peak,'ambient mix did not follow the ripples');
assert.equal(still.foam+air.count+spray.count+spray.drops.length,0);
assert.ok(water.a.every(x=>x===0),'ambience injected a ripple');
// Gentle tilts, taps and stirring do not automatically create whitewater.
resetAll();
const center=[0,-.24,0];
const tap=listen();
water.disturb(0,0,.056,.067);
air.disturb(center,false);
spray.splash(center);
assert.ok(spray.drops.length && spray.drops.every(d=>d.size<8.2*MM),'tap spray out of scale');
coupled(15);
const crown=sheetProfile();
spray.reconstruct();
assert.ok(spray.field.some(x=>x>85),'crown never entered the liquid volume');
assert.ok(spray.proximity.includes(0) && spray.proximity.some(v=>v>6),'missing splash bounds');
assert.ok(crown.visible>300 && crown.high>.12 && crown.high<.36,'tap crown missing or out of scale');
assert.ok(spray.drops.some(d=>tank.distance(...d.p)*METRES>crown.high),'no detached droplets');
coupled(21);
assert.ok(sheetProfile().nearCenter>5,'missing rebound jet');
assert.equal(air.count,0,'tap created underwater foam');
coupled(65);
assert.ok(tap.peak>0 && tap.foam>0,'missing tap sound or surface froth');
assert.equal(spray.count+spray.drops.length+spray.cavities.length,0,'tap spray never settled');
coupled(50,j=>{
  assert.equal(air.count,0,'a tap or stir automatically injected bubbles');
  if(j<30 && j%3===0) air.disturb([j/45-.33,-.24,0],true);
});
resetAll();
coupled(170,j=>{
  if(j<135) tank.tilt([.8,0,.6],Math.PI/6/135);
  assert.equal(air.count+spray.drops.length+spray.count,0,'a slow tilt produced a splash or foam');
  assert.equal(foam.parcels.length,0,'a slow tilt produced a film');
});
// Fast flow parallel to a flat surface alone is not a breaking crest.
resetAll();
tank.vel[0].fill(2);
air.breakers([0,1,0]);
assert.equal(air.count,0,'fast tangential flow alone emitted air');
assert.equal(spray.count,0,'fast tangential flow alone threw a sheet');

// The wave button should give a short, localized plume at the striking wall.
resetAll();
const impact=listen();
tank.surge([Math.sin(.94),0,Math.cos(.94)]);
coupled(20);
const wave=sheetProfile();
assert.ok(wave.high>.14 && wave.high<.55 && wave.visible>120,'wave spray failed to clear its crest');
console.log('Splash heights above surface, tap',Math.round(crown.high*100),'cm, wave',Math.round(wave.high*100),'cm');
assert.ok(air.beads>0 && air.clouds>0 && air.count<650,'missing or excessive impact bubbles');
const sizes=[], depths=[];
for(let j=0;j<air.count;++j) {
  const [x,y,z]=air.pos.subarray(3*j,3*j+3);
  assert.ok(Math.max(x,z)>.79,'air emitted away from the striking wall');
  sizes.push(2*air.radius[j]/MM);
  if(!air.froth[j]) depths.push(-tank.distance(x,y,z)*METRES);
}
const quantile=(values,fraction)=>values.sort((a,b)=>a-b)[Math.floor(values.length*fraction)];
const median=quantile(sizes,.5), plume=quantile(depths,.5);
assert.ok(median>1 && median<4 && quantile(sizes,.95)<6 && sizes.at(-1)<9,'bubble size out of scale');
assert.ok(plume>.025 && plume<.16,'entrainment depth out of scale');
console.log('Median bubble diameter',median.toFixed(1),'mm, median plume depth',(plume*100).toFixed(1),'cm');
coupled(32);
assert.ok(impact.foam>4*tap.foam && foam.parcels.length>tap.foam,'wake too weak or tap froth too dense');
const film=new Uint8Array(air.density.length);
foam.paint(film);
assert.ok(film.filter(v=>v>55).length>100,'returning water left no visible surface foam');
console.log('Peak 200 ms RMS, tap',(20*Math.log10(tap.peak)).toFixed(1),'dBFS, wave',(20*Math.log10(impact.peak)).toFixed(1),'dBFS');
// Compression should leave a clear step up from a tap to the Wave button,
// while bounding both sustained and instantaneous levels before master gain.
assert.ok(tap.peak>calm.peak*1.4 && impact.peak>1.5*tap.peak,'tap and Wave lost their dynamic range');
assert.ok(impact.peak<.063 && impact.samplePeak<.26,'a single wave was too loud');
assert.ok(air.beads>0 && air.clouds>air.beads,'the plume should rise into short-lived surface froth');
coupled(154);
assert.equal(foam.parcels.length,0,'foam failed to disperse');
assert.equal(air.count,0,'whitewater lingered after wave passed');
assert.equal(spray.count+spray.drops.length,0,'airborne water remained after the wave');
// Check the two controls independently. The push sets the initial velocity.
// Damping changes the decay of both the slosh and local surface disturbances.
function response(push,damping) {
  resetAll();
  controls.push.value=push;
  controls.damping.value=damping;
  tank.surge([1,0,0]);
  const speed=Math.max(...tank.vel[0])*METRES;
  water.disturb(0,0,.056,.067);
  water.update(1.5);
  const ripples=water.a.reduce((sum,x,i)=>sum+x*x+water.b[i]**2,0);
  advance(210);
  let energy=0;
  for(const i of tank.cells) if(tank.phi[i]<0) for(const axis of tank.vel) energy+=axis[i]**2;
  return {speed,ripples,energy};
}
const gentle=response(.4,1), strong=response(2.4,1);
assert.ok(Math.abs(strong.speed/gentle.speed-6)<.01,'Wave push was disconnected from the solver');
const slow=response(1.65,.25), fast=response(1.65,2.5);
assert.equal(slow.speed,fast.speed,'damping changed the initial push');
assert.ok(slow.energy>4*fast.energy && slow.ripples>2*fast.ripples,'damping failed to settle the water');
// Repeated head-on waves are louder than isolated diagonal impacts.
resetAll();
controls.push.value=2.4;
const overlap=listen();
coupled(90,j=>{if(j%12===0) tank.surge([1,0,0]);});
assert.ok(overlap.peak<.082 && overlap.samplePeak<.26,'overlapping wave audio built up too far');
console.log('Ambient and stacked waves, peak 200 ms RMS',(20*Math.log10(calm.peak)).toFixed(1),
            (20*Math.log10(overlap.peak)).toFixed(1),'dBFS');
// A fast roll must lift spray, keep it inside moving faces and let a
// near-wall splash reset without a delayed rebound on the next frame.
resetAll();
tank.tilt([.8,0,.6],2.06);
let rollSplash=false;
coupled(130,j=>{
  checkSprayBounds();
  if(j%5===0 && sheetProfile().visible>50) rollSplash=true;
});
assert.ok(rollSplash,'rolling the tank failed to throw spray');
spray.splash(turn(tank.q,[.975,-.2,.975]));
checkSprayBounds();
assert.ok(spray.cavities.length);
spray.reset();
assert.equal(spray.cavities.length+spray.count+spray.drops.length,0);
resetAll();
tank.surge([.81,0,.59]);
coupled(22);
assert.ok(air.count>0);
controls.depth.value=15;
tank.fill=depthSetting();
tank.moveSurface(0);
air.refit();
for(let j=0;j<air.count;++j) {
  assert.ok(tank.distance(...air.pos.subarray(3*j,3*j+3))<=.025,'air left suspended above lowered fill');
}
resetAll();
tank.tilt([1,0,0],Math.PI);
coupled(180);
assert.ok(air.beads>0 && air.clouds>0,'inversion did not produce bubbles and foam');
assert.ok(air.pinchOffs>0,'no trapped gas detected on inversion');
coupled(45);
assert.ok(tank.cells.every(i=>tank.loc[1][i]>-.7 || tank.phi[i]>0),'a film stuck to the lid after inversion');
coupled(440);
assert.equal(air.count,0,'air remained after inversion settled');
resetAll();
assert.equal(air.count,0);
assert.ok(air.density.every(v=>v===0),'reset left stale foam');
// Rotate the listener with the camera. The simulation and sound source
// stay in place, while the louder stereo channel should switch sides.
for(const side of [-1,1]) {
  sound.clear();
  sound.active=true;
  sound.measure([side,0,0]);
  sound.drop([.8,0,0],.004,2.3);
  sound.measure([side,0,0]);
  synth.render(left,right);
  const power=a=>a.reduce((s,x)=>s+x*x,0);
  assert.ok(side>0 ? power(right)>power(left)*1.8 : power(left)>power(right)*1.8,'camera-relative panning failed');
}
sound.clear();
synth.render(left,right);
assert.ok(!left.some(Boolean) && !right.some(Boolean),'reset left audible echoes');
console.log('Water physics tests passed');
