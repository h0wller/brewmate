// Visual source: owner-reviewed 26 Dec Living Enso prototype.
// SHA256 of source archive: ef35fd98330df3018c6ce689fa2ce6f5e77d4919fcff2fe6d72638c292564b33.
// Authored rig geometry, gaze, glass taps and hand-walk timeline retained.
// The caller supplies real app state and an explicit mounted action anchor.
export function mountLivingEnso(anchor, instanceId, dock, onPlacement = () => {}) {
const app={route:"compare",initiative:true,breathe:true}, reduced=matchMedia("(prefers-reduced-motion: reduce)"); const svgNS="http://www.w3.org/2000/svg", ensoSize=58; const clamp01=x=>Math.max(0,Math.min(1,x)),ease=x=>{x=clamp01(x);return x*x*(3-2*x)}; const pose=(x,y,r=0,sx=1,sy=sx)=>`translate(${(x-ensoSize/2).toFixed(2)}px,${(y-ensoSize/2).toFixed(2)}px) scale(${sx},${sy}) rotate(${r}deg)`;
const companion=document.createElement("div");companion.className="living-enso"; companion.dataset.livingEnso="";companion.hidden=true;companion.setAttribute("aria-hidden","true");document.body.append(companion);
let reportedPlacement = 'hidden';
function reportPlacement(next){if(reportedPlacement!==next){reportedPlacement=next;onPlacement(next)}}
const ringPath=(()=>{const a=[];for(let i=0;i<120;i++){let t=i/119,th=(70+327*t)*Math.PI/180,w=5.5+17*Math.sin(Math.PI*t)+4*t;a.push({x:150+72*Math.cos(th),y:150+71*Math.sin(th),dx:Math.cos(th)*w*.62,dy:Math.sin(th)*w*.62,tx:-Math.sin(th)*w*.62,ty:Math.cos(th)*w*.62})};const fmt=(x,y)=>x.toFixed(2)+','+y.toFixed(2);const first=a[0],last=a.at(-1),outer=a.map(p=>fmt(p.x+p.dx,p.y+p.dy)),inner=a.slice().reverse().map(p=>fmt(p.x-p.dx,p.y-p.dy));return 'M'+outer.join(' L')+' Q'+fmt(last.x+last.tx,last.y+last.ty)+' '+inner.join(' L')+' Q'+fmt(first.x-first.tx,first.y-first.ty)+' '+outer[0]+' Z'})();
companion.innerHTML='<svg viewBox="0 0 300 300" aria-hidden="true"><defs><linearGradient id="ink" x1="10%" y1="10%" x2="95%" y2="90%"><stop stop-color="#33443e"/><stop offset=".48" stop-color="#58684d"/><stop offset=".75" stop-color="#a59e64"/><stop offset="1" stop-color="#48553d"/></linearGradient></defs><g transform="translate(150 150) scale(1.43) translate(-150 -150) rotate(-97 150 150)"><path class="ring-core" d="'+ringPath+'" fill="url(#ink)"/></g><g id="study-limbs"/></svg>';
const svg=companion.querySelector("svg");
const ink=svg.querySelector('#ink'); ink.id=instanceId+'-ink';
svg.querySelector('.ring-core').setAttribute('fill','url(#'+ink.id+')');function restoreBody(){clearWalk()}
let compareGesture=null,compareRAF=0,toolLength=0;
const longTool=true,handWalk=true;
const compareEyes=document.createElementNS(svgNS,'g');compareEyes.setAttribute('aria-hidden','true');compareEyes.id='compare-eyes';svg.append(compareEyes);const eyePaths=Array.from({length:2},()=>{let p=document.createElementNS(svgNS,'path');p.setAttribute('fill','#354b34');compareEyes.append(p);return p});
function drawEye(path,cx,cy,rx,ry,inv){const points=Array.from({length:24},(_,i)=>{let a=i/24*Math.PI*2,p=new DOMPoint(cx+rx*Math.cos(a),cy+ry*Math.sin(a)).matrixTransform(inv);return `${p.x.toFixed(2)},${p.y.toFixed(2)}`});path.setAttribute('d','M'+points.join(' L')+' Z')}
function drawCompareEyes(target,attention=0,pleased=0,audience=0,blink=0){if(!['compare','journal'].includes(app.route)){compareEyes.style.display='none';return}const mat=svg.getScreenCTM();if(!mat)return;compareEyes.style.display='';const inv=mat.inverse(),center=new DOMPoint(150,150).matrixTransform(mat),small=innerWidth<350;let dx=target?target.x-center.x:0,dy=target?target.y-center.y:0,len=Math.hypot(dx,dy)||1,amount=(small?5.3:6.5)*attention*(1-audience),x=center.x+dx/len*amount,y=center.y-2.2+dy/len*amount-attention*.9*(1-audience)-.75*audience;
const h=((small?1.5:1.6)+attention*(small?.70:.95)*(1-audience)+audience*.4)*(1-.75*blink);drawEye(eyePaths[0],x-3.5,y-.48*attention*(1-audience)-.22*audience,1.9-attention*.18*(1-audience),h,inv);drawEye(eyePaths[1],x+3.5,y+.2*attention*(1-audience),1.9-attention*.18*(1-audience),h*(1-.04*(1-audience)-.15*audience),inv);
if(pleased>.12){const c=(x,y)=>{const p=new DOMPoint(x,y).matrixTransform(inv);return `${p.x.toFixed(2)},${p.y.toFixed(2)}`};for(let i=0;i<2;i++){let xx=x+(i?3.5:-3.5),yy=y+(i?.15:-.35),rise=2.1+pleased*.7;eyePaths[i].setAttribute('d',`M${c(xx-2.3,yy+.8)} Q${c(xx,yy-rise)} ${c(xx+2.3,yy+.8)} L${c(xx+1.2,yy+1.6)} Q${c(xx,yy-.35)} ${c(xx-1.2,yy+1.6)} Z`)}}}
const pointerRig=document.createElementNS(svgNS,'g');pointerRig.id='held-pointer';pointerRig.setAttribute('aria-hidden','true');pointerRig.style.display='none';pointerRig.style.pointerEvents='none';
const toolGroup=document.createElementNS(svgNS,'g');toolGroup.id='pointer-tool';pointerRig.append(toolGroup);const clip=document.createElementNS(svgNS,'clipPath');clip.id=instanceId+'-pointer-reveal';const clipShape=document.createElementNS(svgNS,'path');clip.append(clipShape);svg.querySelector('defs').append(clip);toolGroup.setAttribute('clip-path','url(#'+clip.id+')');
function rigPath(parent,id,fill,stroke,width){const p=document.createElementNS(svgNS,'path');p.id=id;p.setAttribute('fill',fill);p.setAttribute('stroke',stroke);p.setAttribute('stroke-width',width);p.setAttribute('stroke-linecap','round');p.setAttribute('stroke-linejoin','round');p.setAttribute('vector-effect','non-scaling-stroke');parent.append(p);return p}
const brace=rigPath(pointerRig,'pointer-brace','none','#455a41',2.8),braceFoot=rigPath(pointerRig,'pointer-brace-foot','none','#455a41',2.2),arm=rigPath(pointerRig,'pointer-arm','none','#455a41',3.3),rod=rigPath(toolGroup,'pointer-rod','none','#465a43',2.0),rodDetail=rigPath(toolGroup,'pointer-telescope','none','#687a58',1.1),handle=rigPath(toolGroup,'pointer-handle','none','#2f4230',4.3),collar=rigPath(toolGroup,'pointer-collars','none','#354b34',2.9),finger=rigPath(toolGroup,'pointer-finger','#8c9d68','#2f4230',1.08),crease=rigPath(toolGroup,'pointer-finger-crease','none','#344a35',.8),gripPalm=rigPath(toolGroup,'pointer-grip','#8c9d68','#2f4230',1),gripFold=rigPath(toolGroup,'pointer-grip-fold','none','#374d36',.8),impactMark=rigPath(pointerRig,'pointer-impact','none','#455a41',1.0),tipShadow=rigPath(pointerRig,'pointer-shadow','#665b36','none',0),glassReflection=rigPath(pointerRig,'glass-contact-reflection','none','#8f793a',1.15);pointerRig.insertBefore(tipShadow,toolGroup);pointerRig.insertBefore(glassReflection,toolGroup);
// Arm is behind the same body; tool and its grasp emerge only to the left of the shoulder.
svg.insertBefore(pointerRig,svg.querySelector('#study-limbs'));arm.setAttribute('clip-path','url(#'+clip.id+')');
const legsRig=document.createElementNS(svgNS,'g');legsRig.id='walking-legs';legsRig.setAttribute('aria-hidden','true');legsRig.style.pointerEvents='none';legsRig.style.display='none';svg.insertBefore(legsRig,svg.querySelector('#study-limbs'));
const legShadow=rigPath(legsRig,'walking-shadow','#665b36','none',0),legs=[rigPath(legsRig,'walk-left','#526749','none',0),rigPath(legsRig,'walk-right','#526749','none',0)],feet=[rigPath(legsRig,'foot-left','#526749','#3e5139',.65),rigPath(legsRig,'foot-right','#526749','#3e5139',.65)];
// One material: each ribbon begins in the local contour tone and darkens gently towards its palm.
const limbGradients=legs.map((p,i)=>{const g=document.createElementNS(svgNS,'linearGradient');g.id=instanceId+'-palm-material-'+i;g.setAttribute('gradientUnits','userSpaceOnUse');for(const [offset,color] of [['0',i?'#788351':'#929761'],['.32','#586d4c'],['1','#455a41']]){const stop=document.createElementNS(svgNS,'stop');stop.setAttribute('offset',offset);stop.setAttribute('stop-color',color);g.append(stop)}svg.querySelector('defs').append(g);p.setAttribute('fill','url(#'+g.id+')');return g});
const WALK_START=5050,WALK_END=6350,RECOVER_END=6620,WALK_MS=325;
function clearWalk(){legsRig.style.display='none';for(const p of [legShadow,...legs,...feet])p.setAttribute('d','');delete legsRig.dataset.walk;}
function drawWalk(a,ms,staticDock=false){
 if(!a||app.route!=='compare'||(!staticDock&&ms<4740)){clearWalk();return}
 const mat=svg.getScreenCTM();if(!mat)return;const inv=mat.inverse(),ring=svg.querySelector('.ring-core'),c=new DOMPoint(150,150).matrixTransform(mat);
 legsRig.style.display='';const start=a.left+a.workX+3,dock=a.left+a.x,step=(dock-start)/4,floor=Math.min(a.bottom-5,a.top+a.workY+29),grow=staticDock?1:ease((ms-4740)/280);
 const world=(x,y)=>{const p=new DOMPoint(x,y).matrixTransform(inv);return `${p.x.toFixed(3)},${p.y.toFixed(3)}`};
 // Stable material-space shoulders: the arms grow out of the same ring path,
 // rather than picking a new point every frame. Their roots stay inside the contour.
 const ringMatrix=ring.getScreenCTM(),anchor=i=>{const angle=(i?319:83)*Math.PI/180;const p=new DOMPoint(150+72*Math.cos(angle),150+71*Math.sin(angle)).matrixTransform(ringMatrix);return{x:p.x,y:p.y};};
 const stance=handWalk?10:7;const state=[{x:start-stance,y:floor,phase:'plant'},{x:start+stance,y:floor,phase:'plant'}];if(staticDock){state[0].x=dock-stance;state[1].x=dock+stance;}
 else{for(let k=0;k<4;k++){const i=k%2===0?1:0,s=WALK_START+k*WALK_MS,end=s+WALK_MS,target=start+(k+1)*step+(i?stance:-stance);if(ms>=end){state[i].x=target;continue}if(ms>=s){const u=clamp01((ms-s)/WALK_MS);state[i].x=mix(state[i].x,target,ease(u));state[i].y=floor-(handWalk?7.2:4.7)*Math.sin(Math.PI*u);state[i].phase='swing';}break}
 if(ms>=WALK_END){const u=clamp01((ms-WALK_END)/(RECOVER_END-WALK_END));state[1].x=mix(state[1].x,dock+stance,ease(u));state[1].y=floor-4.8*Math.sin(Math.PI*u);state[1].phase=u<1?'swing':'plant';}}
 for(let i=0;i<2;i++){
 const a1=anchor(i),foot=state[i],g=staticDock?1:ease((ms-(i?4820:4740))/200),x=mix(a1.x,foot.x,g),y=mix(a1.y,foot.y,g);
 // Organic tapered ribbon; root extends from the ring material, then the curved
 // forearm narrows into a palm. The centerline terminates inside that same palm.
 const wrist={x,y:y-2.5*g},outward={x:a1.x-c.x,y:a1.y-c.y},ol=Math.hypot(outward.x,outward.y)||1,
 c1={x:a1.x+outward.x/ol*4.6*g,y:a1.y+outward.y/ol*4.6*g},
 c2={x:wrist.x-(i?2.2:-2.2)*g,y:wrist.y-4*g};
 const left=[],right=[];
 for(let j=0;j<=16;j++){let t=j/16,u=1-t,px=u*u*u*a1.x+3*u*u*t*c1.x+3*u*t*t*c2.x+t*t*t*wrist.x,py=u*u*u*a1.y+3*u*u*t*c1.y+3*u*t*t*c2.y+t*t*t*wrist.y,
 dx=3*u*u*(c1.x-a1.x)+6*u*t*(c2.x-c1.x)+3*t*t*(wrist.x-c2.x),dy=3*u*u*(c1.y-a1.y)+6*u*t*(c2.y-c1.y)+3*t*t*(wrist.y-c2.y),d=Math.hypot(dx,dy)||1,w=(2.20-1.10*t)*g;
 left.push(world(px-dy/d*w,py+dx/d*w));right.unshift(world(px+dy/d*w,py-dx/d*w));}
 const startLocal=new DOMPoint(a1.x,a1.y).matrixTransform(inv),endLocal=new DOMPoint(wrist.x,wrist.y).matrixTransform(inv);
 Object.entries({x1:startLocal.x,y1:startLocal.y,x2:endLocal.x,y2:endLocal.y}).forEach(([k,v])=>limbGradients[i].setAttribute(k,String(v)));
 legs[i].setAttribute('d',g>.01?'M'+left.join(' L')+' L'+right.join(' L')+' Z':'');
 Object.assign(legs[i].dataset,{rootX:String(a1.x),rootY:String(a1.y),wristX:String(wrist.x),wristY:String(wrist.y),supportX:String(x),supportY:String(y),growth:String(g)});
 // Rounded palm, one thumb and three short fingers. When planted, the fingertips
 // flatten into the contact plane, not a shoe; during swing the palm rolls forward.
 const swing=foot.phase==='swing',r=swing?.22:0,cs=Math.cos(r),sn=Math.sin(r),q=(u,v)=>world(x+(u*cs-v*sn)*g,y+(u*sn+v*cs)*g*(swing?1:.86));
 feet[i].setAttribute('d',g>.01?`M${q(-3.4,-1.3)} Q${q(-5,-2.4)} ${q(-3.6,-3.9)} Q${q(-1.9,-4.6)} ${q(-.5,-3.6)} Q${q(1.2,-5.3)} ${q(3,-3.3)} L${q(5.8,-1.45)} Q${q(7.1,-.3)} ${q(5.3,.3)} L${q(3.2,-.65)} Q${q(3.8,.8)} ${q(2.1,.85)} L${q(.8,-.35)} Q${q(1.2,1.05)} ${q(-.4,.85)} L${q(-1.8,-.15)} Q${q(-3.7,.5)} ${q(-3.4,-1.3)} Z`:'');
 }
 const span=6+Math.abs(state[0].x-state[1].x)*.44,mid=(state[0].x+state[1].x)/2;
 legShadow.setAttribute('d',`M${world(mid-span,floor+1)} Q${world(mid,floor-1.6)} ${world(mid+span,floor+1)} Q${world(mid,floor+3)} ${world(mid-span,floor+1)} Z`);legShadow.style.opacity=String(.105*grow);
 Object.assign(legsRig.dataset,{walk:String(!staticDock),leftX:String(state[0].x),rightX:String(state[1].x),leftY:String(state[0].y),rightY:String(state[1].y),leftPhase:state[0].phase,rightPhase:state[1].phase,floor:String(floor),grow:String(grow)});
}
function clearPointer(){pointerRig.style.display='none';if(app.route!=='compare')clearWalk();for(const p of [brace,braceFoot,arm,rod,rodDetail,handle,collar,finger,crease,gripPalm,gripFold,impactMark,tipShadow,glassReflection])p.setAttribute('d','');toolLength=0;}
function textRect(node){let r=new Range();r.selectNodeContents(node);return r.getBoundingClientRect()}
function compareAnchor(){const card=anchor();if(!card||!card.isConnected)return null;const h=card.querySelector('[data-enso-target]');if(!h)return null;const p=card.getBoundingClientRect(),r=textRect(h),small=innerWidth<351;const target={x:r.right+2,y:r.top+r.height/2};const navRect=document.querySelector('.tabs.bmux-live-tabs')?.getBoundingClientRect(),safeBottom=navRect&&navRect.top>innerHeight/2?navRect.top:innerHeight;const toolbar=dock()?.closest('.study-masthead:not(.today-study-badge),.today-title,.timer-links')?.getBoundingClientRect(),safeTop=toolbar&&toolbar.top>=0&&toolbar.top<innerHeight/2?toolbar.bottom:0;const hero=card.hasAttribute('data-enso-hero'),restX=p.right-(hero?42:23),workX=hero?restX:Math.min(restX-17,target.x+63);const hit=document.elementFromPoint(Math.max(0,Math.min(innerWidth-1,r.left+1)),target.y);if(!hit||!card.contains(hit)||target.y<safeTop+28||target.y>safeBottom-36||restX>innerWidth||target.x+(hero?35:30)>restX)return null;const y=hero?p.top+p.height/2:target.y;if(hero&&(y-39<safeTop||y+39>safeBottom))return null;return {x:restX,y,scale:hero?(small?1.25:1.35):(small?.82:.97),left:0,top:0,bottom:p.bottom,workX,workY:hero?y:target.y,target,small,delta:target};}
function placeCompare(a=compareAnchor()){if(!a)return;companion.hidden=false;companion.dataset.ensoPlacement='anchor';companion.toggleAttribute('data-on-dark',!!anchor()?.closest('.guided-clock,.study-plan-change,.study-cup-question,.guided-proposal'));const grounded=true;companion.style.transform=pose(a.x,a.y,grounded?175:156,a.scale);companion.style.zIndex='4';companion.style.filter='none';drawCompareEyes(a.delta,0);compareEyes.dataset.audience='0';if(grounded)drawWalk(a,RECOVER_END,true);else clearWalk();reportPlacement('anchor');}
const mix=(a,b,t)=>a+(b-a)*t;
function gapAt(t){const keys=[[.30,68],[.37,30],[.45,8],[.49,0],[.525,0],[.56,8],[.62,8],[.66,0],[.69,0],[.73,9],[.80,35],[.86,80]];if(t<=keys[0][0])return keys[0][1];for(let i=1;i<keys.length;i++)if(t<=keys[i][0])return mix(keys[i-1][1],keys[i][1],ease((t-keys[i-1][0])/(keys[i][0]-keys[i-1][0])));return 80;}
// Angular gesture: a rigid wand revolves about the palm at two short downstrokes; the paper contact is not a shove.
function swingAt(t){
 const keys=[[.36,.16],[.44,.24],[.478,.24],[.49,-.105],[.507,-.105],[.533,.13],[.56,.045],[.615,.238],[.648,.238],[.66,-.105],[.677,-.105],[.703,.13],[.73,.19],[.78,.16]];
 for(let i=1;i<keys.length;i++) if(t<=keys[i][0]){
 const u=clamp01((t-keys[i-1][0])/(keys[i][0]-keys[i-1][0]));
 const downstroke=keys[i][1]===-.105&&keys[i-1][1]>0;
 return mix(keys[i-1][1],keys[i][1],downstroke?u*u:ease(u));}
 return .16;
}
function drawPointer(a,t){if(t<.30||t>.86){pointerRig.style.display='none';return}const mat=svg.getScreenCTM();if(!mat)return;const inv=mat.inverse(),root=new DOMPoint(244,192).matrixTransform(mat),target=a.target;let dx=root.x-target.x,dy=root.y-target.y,len=Math.hypot(dx,dy)||1;
if(!toolLength&&t>=.30)toolLength=Math.max(29,len-17);const length=toolLength,draw=ease((t-.30)/.11)*(1-ease((t-.78)/.08));pointerRig.style.display='';pointerRig.style.opacity=String(Math.max(.01,draw));const g=gapAt(t);
const revealTip={x:target.x+g,y:target.y},revealAngle=Math.atan2(root.y-revealTip.y,Math.max(1,root.x-revealTip.x));
const toolLen=longTool?length*(.70+.30*draw):length;
const engage=ease((t-.36)/.08)*(1-ease((t-.73)/.07)),swing=swingAt(t),hitAngle=-.12;
// The pointer belongs to the viewer-facing side of glass, above the interface. In 2D the
// projected tip descends towards a stationary surface shadow; z never becomes negative.
const lift=clamp01((swing+.105)/.345),height=lift*11.4,tapAngle=hitAngle+lift*.28;
const projection=.91+.065*lift,projected=toolLen*mix(1,projection,engage),pitch=Math.acos(mix(1,projection,engage));
const tapTip={x:target.x+4.5*lift,y:target.y-height};
const angle=mix(revealAngle,tapAngle,engage),bx=Math.cos(angle),by=Math.sin(angle),nx=-by,ny=bx;
const tip={x:mix(revealTip.x,tapTip.x,engage),y:mix(revealTip.y,tapTip.y,engage)},grip={x:tip.x+bx*projected,y:tip.y+by*projected};
const to=(x,y)=>{const p=new DOMPoint(x,y).matrixTransform(inv);return `${p.x.toFixed(3)},${p.y.toFixed(3)}`};const headScale=.96+.16*lift*engage,headWidth=.94+.15*lift*engage;const P=(u,v)=>to(tip.x+bx*u*projection*headScale+nx*v*headWidth,tip.y+by*u*projection*headScale+ny*v*headWidth),G=(u,v)=>to(grip.x+bx*u*projection+nx*v,grip.y+by*u*projection+ny*v);
// Stable shoulder root and folded arm. The little closed hand surrounds the shaft.
// The shoulder, elbow and wrist participate in the same weight transfer. A low brace stays on the page.
// The wrist belongs to the palm in tool space. The elbow solves two fixed-length links during the visible taps.
const wrist={x:grip.x+3.5*nx,y:grip.y+3.5*ny};
const wx=wrist.x-root.x,wy=wrist.y-root.y,d=Math.hypot(wx,wy)||.001,ux=wx/d,uy=wy/d;
const upper=11.8,lower=12.8,linkD=Math.max(1.05,Math.min(d,upper+lower-.04)),along=(upper*upper-lower*lower+linkD*linkD)/(2*linkD),bend=Math.sqrt(Math.max(0,upper*upper-along*along));
const elbow={x:root.x+ux*along+uy*bend,y:root.y+uy*along-ux*bend};
const q1={x:root.x+(elbow.x-root.x)*.78,y:root.y+(elbow.y-root.y)*.78},q2={x:elbow.x+(wrist.x-elbow.x)*.22,y:elbow.y+(wrist.y-elbow.y)*.22};
arm.setAttribute('d',`M${to(root.x,root.y)} L${to(q1.x,q1.y)} Q${to(elbow.x,elbow.y)} ${to(q2.x,q2.y)} L${to(wrist.x,wrist.y)}`);
Object.assign(pointerRig.dataset,{wristX:String(wrist.x),wristY:String(wrist.y),elbowX:String(elbow.x),elbowY:String(elbow.y),toolAngle:String(angle),centerX:String(new DOMPoint(150,150).matrixTransform(mat).x),centerY:String(new DOMPoint(150,150).matrixTransform(mat).y),linkDistance:String(d),gripLocalX:String(new DOMPoint(grip.x,grip.y).matrixTransform(inv).x),gripLocalY:String(new DOMPoint(grip.x,grip.y).matrixTransform(inv).y)});
const bodyCenter=new DOMPoint(150,150).matrixTransform(mat),braceRoot={x:bodyCenter.x+(a.small?15.3:17.2),y:bodyCenter.y+1.5};
const planted=ease((t-.30)/.07)*(1-ease((t-.72)/.10)),handLift=ease((t-.69)/.05),hand={x:braceRoot.x+6*planted,y:braceRoot.y+(9-3*handLift)*planted};
// The free hand stays casually tucked by the hip, lifting a little with the second tap. No weight-bearing leg.
brace.setAttribute('d',`M${to(braceRoot.x,braceRoot.y)} Q${to(braceRoot.x+8*planted,braceRoot.y+3*planted)} ${to(hand.x,hand.y)} Q${to(hand.x-2*planted,hand.y+1*planted)} ${to(hand.x-5*planted,hand.y-2*planted)}`);
braceFoot.setAttribute('d','');
// A real rigid stick held at its back end; extendable alternative adds a second shaft section.
rod.setAttribute('d',`M${G(-6,0)} L${P(19.2,0)}`);rodDetail.setAttribute('d',`M${G(-8,-.25)} L${G(-Math.max(9,toolLen-21),-.25)}`);handle.setAttribute('d',`M${G(4.5,0)} L${G(-7.0,0)}`);collar.setAttribute('d',`M${G(-7.4,0)} L${G(-10.2,0)} M${P(19.5,0)} L${P(21.3,0)}`);
const hitDistance=Math.hypot(tip.x-target.x,tip.y-target.y),contact=engage>.999&&lift<.014&&hitDistance<.5,tipWidth=contact?1.45:2.05;
// A raised object projects a separated soft-looking footprint; on touch it closes under the fingertip.
const shx=target.x+3.0,shy=target.y+1.6,shrx=2.7+lift*2.7,shry=.9+lift*.85;
tipShadow.setAttribute('d',engage>.05?`M${to(shx-shrx,shy)} Q${to(shx-shrx,shy-shry)} ${to(shx,shy-shry)} Q${to(shx+shrx,shy-shry)} ${to(shx+shrx,shy)} Q${to(shx+shrx,shy+shry)} ${to(shx,shy+shry)} Q${to(shx-shrx,shy+shry)} ${to(shx-shrx,shy)} Z`:'');
tipShadow.style.opacity=String(engage*(.28-.13*lift));
// A very short reflected edge lies ON the glass beneath the contact, with the pointer
// above it. The lifted object has no penetrating stroke or effect.
const reflect=contact?1:0;glassReflection.setAttribute('d',reflect>.02?`M${to(target.x+1.5,target.y+1.4)} Q${to(target.x+5,target.y+3.4)} ${to(target.x+10.2,target.y+2.0)}`:'' );glassReflection.style.opacity=String(.36*reflect);
Object.assign(pointerRig.dataset,{projection:String(mix(1,projection,engage)),pitch:String(pitch),physicalLength:String(toolLen),projectedLength:String(projected),headScale:String(headScale),headWidth:String(headWidth),shadowGap:String(shy-tip.y),glassZ:String(height),shadowX:String(shx),shadowY:String(shy)});
// Compact molded finger, longer index, closed knuckles and rounded collar.
finger.setAttribute('d',`M${P(19.6,-2.5)} Q${P(19.6,-5.7)} ${P(17.2,-6.0)} Q${P(14.9,-6.9)} ${P(13.6,-4.3)} Q${P(11.9,-5.6)} ${P(10.7,-2.7)} L${P(2.0,-tipWidth)} Q${P(0,-tipWidth)} ${P(0,0)} Q${P(0,tipWidth)} ${P(2.0,tipWidth)} L${P(10.0,2.4)} Q${P(9.8,5.9)} ${P(13.0,5.9)} Q${P(17.8,6.1)} ${P(19.1,3.8)} L${P(19.7,1.3)} Z`);
crease.setAttribute('d',`M${P(13,-3.0)} Q${P(14.3,-.6)} ${P(13.2,2.6)} M${P(16,-3.3)} Q${P(17.2,-1)} ${P(16.0,2.6)}`);
const pulse=Math.max(ease((t-.49)/.002)*(1-ease((t-.507)/.027)),ease((t-.66)/.002)*(1-ease((t-.677)/.027)));
impactMark.setAttribute('d',pulse>.01?`M${to(target.x-1.6,target.y+1.8)} Q${to(target.x,target.y+2.7)} ${to(target.x+2.5*pulse+1.1,target.y+1.8)}`:'');impactMark.style.opacity=String(.46*pulse);
// An original mittenless grasp, palm BELOW shaft; thumb crosses over it, two curved finger seams.
gripPalm.setAttribute('d',`M${G(4.5,4.2)} Q${G(1.7,6.0)} ${G(-2.2,5.1)} Q${G(-5.3,4)} ${G(-5.3,.5)} Q${G(-6.0,-2.5)} ${G(-3.2,-3.8)} Q${G(-1.5,-5.1)} ${G(-.0,-3.5)} Q${G(1.6,-5.1)} ${G(3.2,-3.7)} Q${G(5.5,-2.0)} ${G(4.1,.1)} L${G(3.6,2.1)} Q${G(5.6,2.8)} ${G(4.5,4.2)} Z`);
gripFold.setAttribute('d',`M${G(-2.9,-2.5)} Q${G(-4.3,.3)} ${G(-2.3,2.4)} M${G(-.2,-2.8)} Q${G(-1.7,.0)} ${G(.1,2.0)} M${G(3.9,.1)} Q${G(1.7,-.8)} ${G(.7,1.9)}`);
// Reveal the tool only outside the fixed shoulder/contour, so it is drawn from behind the body.
const clipX=bodyCenter.x-11; pointerRig.dataset.clipX=String(clipX); clipShape.setAttribute('d',`M${to(-100,-100)} L${to(clipX,-100)} L${to(clipX,2000)} L${to(-100,2000)} Z`);
pointerRig.dataset.tipX=String(tip.x);pointerRig.dataset.tipY=String(tip.y);pointerRig.dataset.targetX=String(target.x);pointerRig.dataset.targetY=String(target.y);pointerRig.dataset.rootX=String(root.x);pointerRig.dataset.rootY=String(root.y);pointerRig.dataset.gripX=String(grip.x);pointerRig.dataset.gripY=String(grip.y);pointerRig.dataset.contact=String(contact);}
function noticeCompare(){if(app.route!=='compare')return;const a=compareAnchor();if(!a||!app.initiative||!app.breathe||reduced.matches||document.hidden)return;const s=a.scale;const f=(offset,x,y,r,sx,sy,easing='cubic-bezier(.25,.68,.25,1)')=>({offset,transform:pose(x,y,r,s*sx,s*sy),easing});
const frames=[f(0,a.x,a.y,156,1,1),f(.08,a.x,a.y,158,1,1),f(.13,a.x+4,a.y+2,151,1.03,.90),f(.25,a.workX,a.workY,156,.95,1.04),f(.30,a.workX+1,a.workY,151,1,1),f(.37,a.workX+1,a.workY,151,1,1),f(.45,a.workX,a.workY,152,1,1),
f(.49,a.workX,a.workY,152,1,1),f(.505,a.workX+.2,a.workY-.2,152,1,1),f(.525,a.workX+1.6,a.workY-.7,154,.99,1.015),f(.56,a.workX+.4,a.workY,152,1,1),
f(.62,a.workX,a.workY,152,1,1),f(.66,a.workX,a.workY,152,1,1),f(.675,a.workX+.2,a.workY-.2,152,1,1),f(.69,a.workX+1.6,a.workY-.7,154,.99,1.015),
f(.73,a.workX+.3,a.workY-.5,152,1,1.01),f(.78,a.workX+2,a.workY-1,151,1,1),f(.85,a.workX+3,a.workY-2,152,1,1.02)];
// Leave the two verified wrist-driven taps on their original 2900 ms timeline.
// The only new beat is a front-facing audience hold after the pointer has retracted.
const gestureDuration=6840,keys=frames.map(k=>({...k,offset:k.offset*2900/gestureDuration}));
const frontPose=(ms,x,y,r,sx,sy)=>({...f(0,x,y,r,sx,sy),offset:ms/gestureDuration});
keys.push(frontPose(2500,a.workX+3,a.workY-2.5,155,1,1.025),frontPose(2590,a.workX+3,a.workY-2,156,1,1.01),frontPose(4700,a.workX+3,a.workY-2,156,1,1.01),frontPose(4820,a.workX+3,a.workY-1,162,1,1),
frontPose(5050,a.workX+3,a.workY-3.1,181,1,1));
const walkSpan=a.x-(a.workX+3);
for(let k=0;k<4;k++){const x=a.workX+3+walkSpan*k/4,next=x+walkSpan/4;
 const mid=frontPose(WALK_START+k*WALK_MS+WALK_MS/2,(x+next)/2,a.y-3.4,184+(k%2?5:-3),1,1.01),end=frontPose(WALK_START+(k+1)*WALK_MS,next,a.y-2.4,181,1,1);mid.easing='linear';end.easing='linear';keys.push(mid,end);}
keys.push(frontPose(RECOVER_END,a.x,a.y-1.4,179,1,1),frontPose(6840,a.x,a.y,175,1,1));
compareGesture=companion.animate(keys,{duration:gestureDuration,fill:'both'});const anim=compareGesture;anim.playbackRate=1.48;function tick(){if(compareGesture!==anim)return;const ms=Number(anim.currentTime||0),t=ms/2900;drawPointer(a,t);
// Do not consume a transient scene until the pointing gesture is actually visible.
// WebKit can deliver a scroll event after route focus/first layout has already shown the ring.
if(pointerRig.style.display!=='none'&&Number(pointerRig.style.opacity)>=.7)seen.add(previous);
const audience=ease((ms-2260)/245)*(1-ease((ms-4700)/200)),attention=ease(t/.08)*(1-ease((ms-4700)/200));
if(ms>=4700&&ms<RECOVER_END){const lead=ease((ms-4700)/135),relax=1-ease((ms-WALK_END)/270);drawCompareEyes({x:a.left+a.x+14,y:a.top+a.y},.72*lead*relax,0,0)}else drawCompareEyes(a.target,attention,0,audience,ease((ms-3880)/55)*(1-ease((ms-3980)/90)));
drawWalk(a,ms);
// No pointer tracking: this is a finite authored eye movement towards the viewer.
compareEyes.dataset.audience=String(audience);compareRAF=requestAnimationFrame(tick)}compareRAF=requestAnimationFrame(tick);anim.finished.then(()=>{if(compareGesture===anim){compareGesture=null;placeCompare();anim.cancel();cancelAnimationFrame(compareRAF);compareRAF=0;clearPointer();restoreBody();settle()}},()=>{});}
let previous="",stay=false,pendingTimer=0,disposed=false,idleTimer=0,staticTimer=0;
const seen=new Set();
function stopMotion(){clearTimeout(pendingTimer);clearTimeout(idleTimer);clearTimeout(staticTimer);if(compareGesture){compareGesture.cancel();compareGesture=null;}cancelAnimationFrame(compareRAF);compareRAF=0;clearPointer();clearWalk();}
function hide(){stopMotion();companion.hidden=true;reportPlacement('hidden');}
function park(){
  const slot=dock(),r=slot?.getBoundingClientRect();
  if(document.hidden||!r||!r.width||!r.height||typeof DOMPoint==='undefined'){companion.hidden=true;reportPlacement('hidden');return;}
  const x=r.left+r.width/2;
  let y=r.top+r.height/2-2,scale=Math.min(1,r.width/58,(r.height+8)/58);
  companion.hidden=false;companion.dataset.ensoPlacement='dock';companion.removeAttribute('data-on-dark');
  companion.style.zIndex='11';companion.style.filter='none';companion.style.transform=pose(x,y,175,scale);
  // Fit the painted ring, not the invisible 58px SVG box. When a sticky
  // surface reaches the viewport edge, reserve both the top safe area and
  // the lower dock/track edge; a pure y-shift could obscure the track.
  const toolbar=slot.closest('.study-masthead:not(.today-study-badge),.today-title,.timer-links');
  const topInset=toolbar?parseFloat(getComputedStyle(toolbar).top)||0:0;
  const visibleTop=window.visualViewport?.offsetTop??0;
  const top=Math.max(0,visibleTop,topInset)+1;
  const bottom=Math.min(r.bottom,visibleTop+(window.visualViewport?.height??innerHeight))-1;
  const ring=svg.querySelector('.ring-core').getBoundingClientRect();
  if(bottom>top&&ring.height>0&&(ring.top<top||ring.bottom>bottom)){
    const ratio=Math.min(1,(bottom-top)/ring.height);
    y=Math.min(bottom-(ring.bottom-y)*ratio,Math.max(top-(ring.top-y)*ratio,y));
    scale*=ratio;
    companion.style.transform=pose(x,y,175,scale);
  }
  const a={x,y,scale,left:0,top:0,bottom:r.bottom,workX:x,workY:y,target:{x,y},small:innerWidth<351};
  drawCompareEyes(a.target,0);drawWalk(a,RECOVER_END,true);reportPlacement('dock');
  // A finite blink, not a distracting permanent breathing/pointer animation.
  if(!reduced.matches)idleTimer=setTimeout(()=>{if(companion.dataset.ensoPlacement!=='dock'||document.hidden)return;drawCompareEyes(a.target,0,0,0,1);idleTimer=setTimeout(()=>{if(companion.dataset.ensoPlacement==='dock'&&!document.hidden)drawCompareEyes(a.target,0);},120);},2400);
}
function settle(){
  stopMotion();
  if(document.hidden){companion.hidden=true;reportPlacement('hidden');return;}
  // A keyboard user owns the stationary dock while it has focus.
  if(dock()?.contains(document.activeElement)){park();return;}
  const a=stay&&previous?compareAnchor():null;
  if(a){placeCompare(a);return;}
  park();
}
function tryShow(){
  if(disposed||!previous||document.hidden)return;
  if(dock()?.contains(document.activeElement)){settle();return;}
  const a=compareAnchor();
  if(!a||typeof DOMPoint==='undefined'){settle();return;}
  if(seen.has(previous)){settle();return;}
  stopMotion();placeCompare(a);
  if(reduced.matches||typeof companion.animate!=='function'){
    seen.add(previous);
    // Keep the real action indicated long enough to read, without any motion.
    // A non-staying cue then rests in the shared dock, never vanishes.
    if(!stay)staticTimer=setTimeout(settle,1800);
    return;
  }
  noticeCompare();
}
function schedule(){clearTimeout(pendingTimer);if(previous&&!seen.has(previous)&&!document.hidden)pendingTimer=setTimeout(tryShow,160);}
function update(key,restBeside=false){if(disposed)return;if(key===previous&&stay===restBeside&&!companion.hidden){if(companion.dataset.ensoPlacement==='dock')settle();return;}previous=key;stay=restBeside;settle();schedule();}
function onScroll(){settle();schedule();}
function onInput(event){
  // Let the stationary native action complete its pointer/keyboard activation
  // without moving the artwork away during the capture phase.
  if(companion.dataset.ensoPlacement==='dock'&&dock()?.contains(event.target))return;
  if(companion.dataset.ensoPlacement==='anchor'&&previous)seen.add(previous);
  settle();
}
const events=["pointerdown","wheel","touchstart","keydown"];
for(const name of events)document.addEventListener(name,onInput,{capture:true,passive:true});
document.addEventListener("scroll",onScroll,{capture:true,passive:true});
window.addEventListener("resize",onScroll);
const viewport=window.visualViewport;
viewport?.addEventListener("resize",onScroll);viewport?.addEventListener("scroll",onScroll);
const visibility=()=>{if(document.hidden)hide();else onScroll()};
const onReduced=()=>{settle();schedule()};
document.addEventListener("visibilitychange",visibility);reduced.addEventListener("change",onReduced);
park();
return {update,dispose(){if(disposed)return;disposed=true;hide();for(const name of events)document.removeEventListener(name,onInput,true);document.removeEventListener("scroll",onScroll,true);window.removeEventListener("resize",onScroll);viewport?.removeEventListener("resize",onScroll);viewport?.removeEventListener("scroll",onScroll);document.removeEventListener("visibilitychange",visibility);reduced.removeEventListener("change",onReduced);companion.remove();}};
}
