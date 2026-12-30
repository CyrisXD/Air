const $ = id => document.getElementById(id)
const video = $('video'), field = $('field'), ctx = field.getContext('2d')
let width = field.width, height = field.height, cols = width/4, rows = height/4
const capture = document.createElement('canvas')
capture.width = width
capture.height = height
const camera = capture.getContext('2d',{willReadFrequently:true})
let map = new ImageData(cols,rows), smooth = new Float32Array(cols*rows*2)

const trackers = new Map()
let tracker, source, reference, frame, result, stream, url, version = 0
let paused = false, busy = false, raw = false, lastTime = -1, lastTick = 0
let live = false, connecting = false, recording = false, videoUpload = true
let split = false, popout, externalDots, resizeTimer
let calibration, percent = '', coverage = 1, weakSince = 0
let demoClock = 1300, recorder, download, fpsStart = 0, frames = 0, cameraFrame = false

// Tracking needs every patch at least this far inside the picture (see gpu.js).
const border = 3
const dotsOnly = location.hash==='#dots'
const steps = [...$('steps').children]
const touch = matchMedia('(pointer:coarse)').matches
const narrow = matchMedia('(max-width:900px)')
narrow.onchange = ui
if (location.protocol==='https:') {
  const address=location.host+location.pathname.replace(/index\.html$/,'')
  document.querySelector('.address').textContent=address
  $('dotsNote').querySelector('a').textContent=address+'#dots'
}
const dotsNote = $('dotsNote').innerHTML

function message(text) { if ($('status').textContent!==text) $('status').textContent=text }
function error(e) { message(e.message || String(e)) }

// Every control's label and availability follows from the current state.
function ui() {
  const lock=!!recorder, dotsUp=split || !!externalDots
  const calibrated=live && !!reference
  document.body.classList.toggle('focus',split || live && narrow.matches)
  const step=calibrated ? 4 : live ? 3 : dotsUp || touch && tracker ? 2 : 1
  const done=[dotsUp || live,live,calibrated,false]
  steps.forEach((item,i)=>{
    item.classList.toggle('done',done[i] && i+1!==step)
    if (i+1===step) item.setAttribute('aria-current','step')
    else item.removeAttribute('aria-current')
  })
  $('split').textContent=split ? 'Close dots' : 'This screen'
  $('split').disabled=lock || !!externalDots
  $('popout').hidden=split
  $('popout').textContent=externalDots ? 'Close dots' : 'Second screen'
  $('popout').disabled=lock
  $('camera').textContent=connecting ? 'Connecting…' : live ? 'Stop camera' : 'Start camera'
  // aria-disabled keeps keyboard focus on a button while it works.
  $('camera').disabled=lock || !tracker
  $('camera').setAttribute('aria-disabled',connecting)
  $('devices').hidden=!live || $('devices').length<2
  $('calibrate').textContent=calibration ? 'Hold still…' : calibrated ? 'Calibrate again' : 'Calibrate'
  $('calibrate').disabled=lock || !live
  $('calibrate').setAttribute('aria-disabled',!!calibration)
  $('dotSettings').hidden=!dotsUp && source!=='demo'
  $('fitRow').hidden=!dotsUp
  $('adjust').hidden=$('dotSettings').hidden && !live
  $('lens').hidden=!live
  for (const id of ['devices','scale','fit','zoom','framing','demo','raw','pause','reference']) $(id).disabled=lock
  $('raw').disabled=lock || !reference
  $('raw').setAttribute('aria-pressed',raw)
  $('pause').disabled=lock || !frame || !!calibration
  $('pause').textContent=!paused ? 'Pause' : $('pause').dataset.restart==='yes' ? 'Replay' : 'Resume'
  $('timeline').hidden=source!=='video'
  $('record').hidden=!live || !window.MediaRecorder || !field.captureStream
  $('record').disabled=!lock && (!result || paused || raw)
  stayAwake()
}

function resize(portrait) {
  const factor = source==='camera' ? 3 : 1
  const size = (portrait ? 360 : 640)*factor
  if (size === width) return
  width = field.width = capture.width = size
  height = field.height = capture.height = (portrait ? 640 : 360)*factor
  cols = width/4
  rows = height/4
  map = new ImageData(cols,rows)
  smooth = new Float32Array(cols*rows*2)
  tracker = trackers.get(width)
  reference=result=null
  field.parentElement.style.aspectRatio=width+'/'+height
  if (source==='video') recording=true
}

// Dots
function grain(context, size) {
  const {width,height} = context.canvas
  context.fillStyle = '#fff'
  context.fillRect(0,0,width,height)
  context.fillStyle = '#111'
  for (let i=0; i<width*height/(size*size)*0.42; i++) {
    context.fillRect(Math.floor(Math.random()*width),Math.floor(Math.random()*height),size,size)
  }
}
function drawPattern() {
  $('size').value=$('scale').value
  const canvas = externalDots || $('dots')
  if (canvas.hidden) return
  const ratio=canvas.ownerDocument.defaultView.devicePixelRatio
  canvas.width=Math.round(canvas.clientWidth*ratio)
  canvas.height=Math.round(canvas.clientHeight*ratio)
  grain(canvas.getContext('2d'),Math.max(1,Math.round(+$('scale').value*ratio)))
}
// New dots or framing make the calibrated picture useless.
function changeDots() {
  drawPattern()
  if (source==='demo') demoDots()
  uncalibrate()
}
function uncalibrate(again=!!reference || !!calibration) {
  if (source!=='camera') return ui()
  stopRecording()
  reference=result=frame=calibration=null
  $('fps').textContent=''
  fpsStart=frames=0
  if (paused) togglePause()
  if (live) message(again ? 'The view changed. Calibrate again.' : 'Fill the picture with dots, then calibrate.')
  ui()
}
function setSplit(open) {
  split=open
  document.body.classList.toggle('split',open)
  $('dots').hidden=!open
  if (open) document.documentElement.requestFullscreen?.().catch(()=>{})
  else if (document.fullscreenElement) document.exitFullscreen()
  scrollTo(0,0)
  changeDots()
}
$('split').onclick=()=>setSplit(!split)
window.addEventListener('keydown',e=>{
  if (split && !recorder && e.key==='Escape') setSplit(false)
})
window.addEventListener('resize',()=>{
  if ($('dots').hidden) return
  clearTimeout(resizeTimer)
  resizeTimer=setTimeout(dotsOnly ? drawPattern : changeDots,120)
})
$('popout').onclick=()=>{
  if (externalDots) return popout.close()
  popout=window.open('', '_blank', 'popup,width=960,height=640')
  if (!popout) {
    $('dotsNote').textContent='The window was blocked. Allow pop-ups for this page and try again.'
    return
  }
  const doc=popout.document
  doc.title='Air dots: move me to the second screen, then click'
  doc.body.style.cssText='margin:0;overflow:hidden'
  externalDots=doc.createElement('canvas')
  externalDots.style.cssText='display:block;width:100vw;height:100vh;cursor:none'
  externalDots.setAttribute('aria-label','Dot pattern. Click or press Enter for full screen.')
  doc.body.append(externalDots)
  function fullscreen() {
    if (!doc.fullscreenElement) externalDots.requestFullscreen().catch(()=>{
      $('dotsNote').textContent='Use the browser’s own full-screen command in the dots window.'
    })
  }
  externalDots.onclick=fullscreen
  popout.onkeydown=e=>{ if(e.key==='Enter') fullscreen() }
  let timer
  popout.onresize=()=>{
    clearTimeout(timer)
    timer=setTimeout(()=>{ if (externalDots) changeDots() },120)
  }
  popout.onpagehide=()=>{
    clearTimeout(timer)
    popout=externalDots=null
    $('dotsNote').innerHTML=dotsNote
    uncalibrate()
  }
  $('dotsNote').textContent='Drag the dots to your second screen, then click them to fill it.'
  changeDots()
}
window.addEventListener('pagehide',()=>popout?.close())
$('scale').oninput=()=>{
  // A size chosen while watching the camera is deliberate, so calibrating keeps it.
  if (live) $('fit').checked=false
  changeDots()
}
$('fullscreen').onclick=()=>field.requestFullscreen().catch(error)

// Calibration: let the desk settle, find the best dot size for this camera, average eight still frames.
const sizes=[1,2,3,4,6,8,12]
function calibrate() {
  if (!live || calibration || recorder) return
  uncalibrate()
  raw=false
  const fit=(split || externalDots) && $('fit').checked
  calibration={after:performance.now()+700,scores:fit ? {} : null,count:0,sum:null,scale:$('scale').value}
  message(fit ? 'Trying a few dot sizes. Keep still…' : 'Hold still…')
  ui()
}
$('calibrate').onclick=calibrate
function noDots() {
  $('scale').value=calibration.scale
  drawPattern()
  calibration=null
  message('Can’t make out the dots. Point the camera at them and check the focus.'+($('devices').length>1 ? ' Wrong camera? Pick another.' : ''))
  ui()
}
function calibrationStep(now) {
  if (now<calibration.after) return
  const pixels=frame.data
  if (!calibration.sum) {
    const {scores}=calibration
    if (scores) {
      // Climb towards the best size until both of its neighbours have scored lower.
      const scale=+$('scale').value
      scores[scale]=detail(pixels)
      const best=+Object.keys(scores).reduce((a,b)=>scores[b]>scores[a] ? b : a)
      const next=[sizes.find(s=>s>best),sizes.findLast(s=>s<best)].find(s=>s && !(s in scores))
      if (!next) calibration.scores=null
      if (next || best!==scale) {
        $('scale').value=next || best
        drawPattern()
        // The camera needs a moment to see the new pattern.
        calibration.after=now+700
        return
      }
    }
    const size=measureDots(pixels)
    if (!size || size>10) return noDots()
    calibration.sum=new Uint16Array(width*height)
  }
  // The tracker reads only the red channel. Averaging reduces camera noise.
  const {sum}=calibration
  for(let i=0;i<sum.length;i++) sum[i]+=pixels[i*4]
  if (++calibration.count<8) return
  const base=new ImageData(width,height)
  for(let i=0;i<sum.length;i++) base.data[i*4]=sum[i]/8
  calibration=null
  setReference(base)
}
// How much the tracker has to hold on to: the average edge strength in its 13×13 patches.
// Dots that are too small blur away. When they are too large, many patches have no edge.
function detail(data) {
  let total=0
  for(let y=12;y<height-12;y+=36) for(let x=12;x<width-12;x+=36) {
    let sum=0
    for(let v=-6;v<=6;v++) for(let u=-6;u<=6;u++) {
      const i=((y+v)*width+x+u)*4, edge=data[i+4]-data[i-4]
      sum+=edge*edge
    }
    total+=Math.sqrt(sum)
  }
  return total
}
// Estimate apparent dot size by the horizontal autocorrelation of the live image.
// Returns 0 without enough contrast, and about half the dot width otherwise.
function measureDots(data) {
  let mean=0, count=0
  for(let i=0;i<data.length;i+=16) { mean+=data[i]; count++ }
  mean/=count
  const correlation = new Float32Array(13)
  for(let y=0;y<height;y+=4) for(let x=0;x<width-13;x+=2) {
    const i=(y*width+x)*4
    for(let k=0;k<13;k++) correlation[k]+=(data[i]-mean)*(data[i+4*k]-mean)
  }
  if (correlation[0]/count<100) return 0
  const half = correlation.findIndex(v => v<correlation[0]/2)
  return half<0 ? 13 : half
}

function render() {
  if (!frame) return
  if (raw || !result) {
    if (frame===video) ctx.drawImage(video,0,0)
    else ctx.putImageData(frame,0,0)
    return
  }
  // Subtract the best-fit plane of horizontal motion, including camera tilt and scale.
  let total=0, drift=0, sx=0, sy=0, xx=0, yy=0, xy=0, dx=0, dy=0
  for(let i=0;i<result.length;i+=4) {
    if (result[i+3] && result[i+2]<0.02) {
      const x=i/4%cols, y=Math.floor(i/4/cols)
      total++
      drift+=result[i]
      sx+=x
      sy+=y
      xx+=x*x
      yy+=y*y
      xy+=x*y
      dx+=x*result[i]
      dy+=y*result[i]
    }
  }
  drift/=total || 1
  sx/=total || 1
  sy/=total || 1
  xx-=total*sx*sx
  yy-=total*sy*sy
  xy-=total*sx*sy
  dx-=total*sx*drift
  dy-=total*sy*drift
  const det=xx*yy-xy*xy
  const slopeX=det>0?(dx*yy-dy*xy)/det:0
  const slopeY=det>0?(dy*xx-dx*xy)/det:0
  // Two short passes give a 5×5 Gaussian blur, excluding untracked patches.
  const gain=+$('gain').value
  for(let y=0;y<rows;y++) for(let x=0;x<cols;x++) {
    let sum=0, weight=0
    for(let k=Math.max(-2,-x);k<=2 && x+k<cols;k++) {
      const j=(y*cols+x+k)*4
      if (!result[j+3] || result[j+2]>=0.02) continue
      const w=k===0?6:Math.abs(k)===1?4:1
      sum+=w*(result[j]-drift-slopeX*(x+k-sx)-slopeY*(y-sy))
      weight+=w
    }
    const i=(y*cols+x)*2
    smooth[i]=sum
    smooth[i+1]=weight
  }
  for(let y=0;y<rows;y++) for(let x=0;x<cols;x++) {
    let sum=0, weight=0
    for(let k=Math.max(-2,-y);k<=2 && y+k<rows;k++) {
      const j=((y+k)*cols+x)*2
      const w=k===0?6:Math.abs(k)===1?4:1
      sum+=w*smooth[j]
      weight+=w*smooth[j+1]
    }
    const i=(y*cols+x)*4
    const value=weight ? 128+gain*sum/weight : 42
    map.data[i]=map.data[i+1]=map.data[i+2]=value
    map.data[i+3]=255
  }
  camera.putImageData(map,0,0)
  ctx.imageSmoothingEnabled=true
  // Omit the tracker’s unmeasured border from the clean video.
  ctx.drawImage(capture,border,border,cols-2*border,rows-2*border,0,0,width,height)
  if (source!=='demo') report(total/((cols-2*border)*(rows-2*border)),drift)
}
function report(tracked, drift) {
  // Wait a second before warning, so a passing hand doesn’t flash a message.
  const now=performance.now()
  if (!coverage) coverage=tracked || 0.01
  if (tracked>=0.65*coverage && Math.abs(drift)<=3.5) weakSince=0
  else weakSince ||= now
  percent=Math.round(tracked*100)+'% tracked'
  if (source==='video') $('fps').textContent=percent
  if (weakSince && now-weakSince>1000) {
    message(source==='camera' ? 'Losing track of the dots. Keep the camera still and calibrate again.' :
      'Losing track of the dots. Find a clear, still frame and use it as still air.')
  } else if (!weakSince) {
    message(coverage<0.65 ? 'Dots fill only part of the picture. '+(source==='camera' ? 'Move the camera closer or zoom in, then calibrate again.' : 'Film them closer for a cleaner image.') :
      source==='camera' ? 'Calibrated. Bring in the heat.' : 'Light and dark show where warm air bends the light.')
  }
}
$('gain').oninput=render
$('raw').onclick=()=>{
  raw=!raw
  render()
  ui()
}

function reset(next) {
  version++
  source=next
  reference=frame=result=calibration=null
  lastTime=-1
  paused=raw=recording=live=connecting=cameraFrame=false
  frames=fpsStart=weakSince=0
  $('fps').textContent=''
  $('pause').dataset.restart='no'
  stream?.getTracks().forEach(track=>track.stop())
  stream=null
  video.pause()
  video.srcObject=null
  video.removeAttribute('src')
  video.load()
  if (url) URL.revokeObjectURL(url)
  url=null
  ui()
}
function setReference(image) {
  reference=image
  tracker.setReference(image.data)
  result=null
  coverage=weakSince=0
  ui()
}

// Simulation: a warm plume that shifts the dots by less than one pixel.
function demo() {
  reset('demo')
  resize(false)
  $('badge').textContent='Simulation'
  message('This is simulated. Follow the steps to see your own air.')
  demoDots()
  paused=matchMedia('(prefers-reduced-motion: reduce)').matches
  ui()
}
function demoDots() {
  // Scaled so the default size suits this small picture.
  grain(camera,$('scale').value*0.75)
  const image=camera.getImageData(0,0,width,height), pixels=image.data
  let from=new Float32Array(width*height), to=from.slice()
  for(let i=0;i<from.length;i++) from[i]=pixels[i*4]
  // Soften the dots as a webcam would, so very small ones blur away here too.
  for(let pass=0;pass<4;pass++) for (const step of [1,width]) {
    for(let i=0;i<from.length;i++) to[i]=(from[i-step]??from[i])/4+from[i]/2+(from[i+step]??from[i])/4
    ;[from,to]=[to,from]
  }
  for(let i=0;i<from.length;i++) pixels.fill(from[i],i*4,i*4+3)
  frame=new ImageData(new Uint8ClampedArray(pixels),width,height)
  setReference(image)
}
// Camera noise, reused from a random place in every frame.
const speckle=Float32Array.from({length:65536},()=>12*(Math.random()+Math.random()-1))
function simulated(t) {
  const base=reference.data
  let grit=Math.floor(Math.random()*65536)
  for(let y=0;y<height;y++) {
    const rise=1-y/height, sway=8+52*rise
    const center=width/2 + sway*(0.7*Math.sin(y/62+t)+0.3*Math.cos(y/27+1.7*t))
    const spread=16+40*rise
    for(let x=0;x<width;x++) {
      const u=(x-center)/spread
      const curl=0.75+0.45*Math.sin(y/21+x/33+2*t)
      const shift=0.6*u*Math.exp(-u*u/2)*curl
      const i=4*(y*width+x)
      const v=base[i]+Math.abs(shift)*(base[i+Math.sign(shift)*4]-base[i])+speckle[grit++&65535]
      frame.data[i]=frame.data[i+1]=frame.data[i+2]=v
    }
  }
}
$('demo').onclick=demo

function togglePause() {
  paused=!paused
  if (source==='camera') {
    if (paused) video.pause()
    else video.play().catch(error)
    $('fps').textContent=paused?'Paused':''
    frames=fpsStart=0
  }
  if (source==='video') {
    if (paused) video.pause()
    else {
      if (video.ended || $('pause').dataset.restart==='yes') video.currentTime=0
      $('pause').dataset.restart='no'
      video.play().catch(error)
    }
  }
  ui()
}
$('pause').onclick=togglePause
$('reference').onclick=()=>{
  if (!frame) return
  recording=raw=false
  setReference(sample())
  lastTime=-1
  render()
}
$('zoom').oninput=$('framing').onchange=()=>{
  $('zoomValue').textContent=Number($('zoom').value).toFixed(1)+'×'
  uncalibrate()
}
function sample() {
  const liveCamera=source==='camera'
  const mode=liveCamera ? $('framing').value : 'full'
  const turn=mode==='left' ? -1 : mode==='right' ? 1 : 0
  const w=video.videoWidth, h=video.videoHeight
  resize(mode==='portrait' || (turn ? w>h : h>w))
  const fit=mode==='portrait' ? Math.max : Math.min
  const ratio=fit(width/(turn?h:w),height/(turn?w:h))*(liveCamera ? +$('zoom').value : 1)
  camera.clearRect(0,0,width,height)
  camera.save()
  camera.translate(width/2,height/2)
  camera.rotate(turn*Math.PI/2)
  camera.scale(ratio,ratio)
  camera.drawImage(video,-w/2,-h/2)
  camera.restore()
  return camera.getImageData(0,0,width,height)
}
function collectReference() {
  if (video.currentTime<1 && !video.ended) return
  recording=false
  // A single sharp frame avoids blurring the dots when the phone settles.
  setReference(frame)
  if (Number.isFinite(video.duration) && video.duration>3) {
    video.pause()
    paused=true
    $('pause').dataset.restart='yes'
    video.currentTime=video.duration/2
    ui()
  }
}
async function tick(now) {
  requestAnimationFrame(tick)
  if (!tracker || busy || (source!=='camera' && now-lastTick<45)) return
  if (source==='demo') {
    if (paused && result) return
    // This clock stops while paused, so dot sizes can be compared on the same plume.
    if (!paused) demoClock+=Math.min(now-lastTick,100)
    simulated(demoClock/1300)
  } else {
    if (source==='camera' && (paused || (!cameraFrame && video.requestVideoFrameCallback))) return
    cameraFrame=false
    if (video.readyState<2 || video.currentTime===lastTime || video.seeking) return
    lastTime=video.currentTime
    const first=!frame, size=width, calibrated=!!reference || !!calibration
    const direct=videoUpload && source==='camera' && reference && !raw &&
      $('framing').value==='full' && +$('zoom').value===1 &&
      video.videoWidth===width && video.videoHeight===height
    frame=direct ? video : sample()
    // Turning the phone turns the picture.
    if (width!==size && calibrated && source==='camera') return uncalibrate(true)
    if (calibration) calibrationStep(now)
    if (source==='video') $('seek').value=video.currentTime
    if (recording) collectReference()
    if (first) ui()
  }
  lastTick=now
  if (!reference || video.seeking) return render()
  const revision=version, base=reference
  busy=true
  try {
    const values=await tracker.measure(frame===video ? video : frame.data)
    if (revision===version && base===reference) {
      const first=!result
      result=values
      render()
      if (first) ui()
      if (source==='camera') {
        if(!fpsStart) fpsStart=now
        else frames++
        if (now-fpsStart>=1000) {
          $('fps').textContent=Math.round(1000*frames/(now-fpsStart))+' fps · '+percent
          fpsStart=now
          frames=0
        }
      }
    }
  } catch(e) {
    // Some browsers can’t copy a playing video straight to the GPU.
    if (frame===video) videoUpload=false
    else error(e)
  }
  finally { busy=false }
}

async function playClip(blob) {
  if (split) setSplit(false)
  reset('video')
  $('badge').textContent='Video'
  message('Using the first second as still air…')
  recording=true
  url=URL.createObjectURL(blob)
  video.src=url
  const revision=version
  try {
    await video.play()
    if (!video.videoWidth) throw Error('No picture')
  } catch {
    if (revision!==version) return
    demo()
    message('This video won’t play in your browser. Try a short H.264 (MP4) clip.')
  }
}
video.onloadedmetadata=()=>{
  if (source==='video') $('seek').max=video.duration
}
video.onended=()=>{
  paused=true
  $('pause').dataset.restart='yes'
  ui()
}
$('seek').oninput=()=>{
  if (recording) return
  $('pause').dataset.restart='no'
  video.currentTime=+$('seek').value
  ui()
}

const cameraErrors={
  NotAllowedError:'Camera blocked. Allow it for this page in your browser and system settings, then try again.',
  NotFoundError:'No camera found. Plug one in, or open this page on your phone.',
  NotReadableError:'Another app is using the camera. Close it and try again.'
}
async function startCamera(deviceId) {
  reset('camera')
  const revision=version
  connecting=true
  $('badge').textContent=''
  ctx.clearRect(0,0,width,height)
  message('Allow camera access when your browser asks.')
  ui()
  try {
    if (!navigator.mediaDevices) throw Error('The camera needs a secure page. Open Air over https or on localhost.')
    const cameraStream=await navigator.mediaDevices.getUserMedia({video:{
      width:{ideal:3840},height:{ideal:2160},frameRate:{ideal:60},
      ...(deviceId ? {deviceId:{exact:deviceId}} : {facingMode:{ideal:'environment'}})
    }})
    if(version!==revision) return cameraStream.getTracks().forEach(track=>track.stop())
    stream=cameraStream
    for (const [w,h] of [[1080,1920],[1920,1080]]) {
      if (!trackers.has(w)) trackers.set(w,await createTracker(w,h))
      if (revision!==version) return
    }
    video.srcObject=stream
    await video.play()
    if(revision!==version) return
    video.requestVideoFrameCallback?.(function ready(){
      if (revision!==version) return
      cameraFrame=true
      video.requestVideoFrameCallback(ready)
    })
    const track=stream.getVideoTracks()[0]
    const showSize=()=>{ if (revision===version) $('badge').textContent='Live · '+video.videoWidth+' × '+video.videoHeight }
    showSize()
    video.onresize=showSize
    track.onended=()=>{
      if(revision!==version) return
      stopRecording()
      demo()
      message('Camera disconnected. Plug it back in and start it again.')
    }
    const cameras=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput')
    if(revision!==version) return
    $('devices').replaceChildren(...cameras.map(d=>new Option(d.label,d.deviceId)))
    $('devices').value=track.getSettings().deviceId
    connecting=false
    live=true
    message('Fill the picture with dots, then calibrate.')
    ui()
    if (narrow.matches) scrollTo(0,0)
  } catch (e) {
    if (revision!==version) return
    demo()
    message(cameraErrors[e.name] || 'The camera didn’t start. '+(e.message || e))
  }
}
$('camera').onclick=()=>{ if (!connecting) live ? demo() : startCamera() }
$('devices').onchange=()=>startCamera($('devices').value)

function stopRecording() {
  if (recorder?.state==='recording') recorder.stop()
}
$('record').onclick=()=>{
  if (recorder) return stopRecording()
  const mimeType=['video/mp4;codecs=avc1.64002a','video/mp4','video/webm;codecs=vp9','video/webm']
    .find(type=>MediaRecorder.isTypeSupported(type)) || ''
  const output=field.captureStream(60)
  try {
    recorder=new MediaRecorder(output,{mimeType,videoBitsPerSecond:40000000})
    const chunks=[]
    const started=performance.now()
    recorder.ondataavailable=e=>{ if(e.data.size) chunks.push(e.data) }
    let failed=false
    recorder.onerror=()=>{ failed=true }
    recorder.onstop=()=>{
      clearInterval(timer)
      output.getTracks().forEach(track=>track.stop())
      $('record').textContent='Record'
      $('record').setAttribute('aria-pressed','false')
      $('saved').hidden=false
      recorder=null
      ui()
      if (!chunks.length) {
        $('saved').textContent='Nothing was recorded. Try again.'
        return
      }
      if(download) URL.revokeObjectURL(download)
      download=URL.createObjectURL(new Blob(chunks,{type:chunks[0].type}))
      const link=document.createElement('a')
      link.href=download
      link.download='Air-'+new Date().toISOString().replace(/[:.]/g,'-')+(chunks[0].type.includes('mp4')?'.mp4':'.webm')
      link.textContent='Download it again'
      const notice=failed ? 'The recording was cut short. ' :
        !reference ? 'The view changed, so recording stopped. ' : ''
      $('saved').replaceChildren(notice+'Saved to your downloads. ',link)
      link.click()
    }
    recorder.start(1000)
    $('record').setAttribute('aria-pressed','true')
    $('record').textContent='Stop · 0 s'
    const timer=setInterval(()=> $('record').textContent='Stop · '+Math.floor((performance.now()-started)/1000)+' s',500)
    ui()
  } catch(e) {
    output.getTracks().forEach(track=>track.stop())
    recorder=null
    ui()
    error(e)
  }
}

// start.py also takes clips from a phone on the same Wi-Fi. A static host has no such endpoint.
let incoming = false, lastUpload = '0'
async function checkPhone() {
  if (incoming || connecting || live) return
  incoming=true
  try {
    const revision = await (await fetch('ready')).text()
    if (revision!==lastUpload && /^\d+$/.test(revision)) {
      const clip=await fetch('clip')
      if (clip.ok && !connecting && !live) {
        lastUpload=revision
        const blob=await clip.blob()
        if (!connecting && !live) await playClip(blob)
      }
    }
  } catch { message('The local server stopped. Start it again and reload.') }
  finally { incoming=false }
}
async function connectPhone() {
  if (!['127.0.0.1','localhost'].includes(location.hostname)) return
  const response=await fetch('phone').catch(()=>null)
  if (!response?.ok) return
  $('phoneLink').textContent='Or open '+await response.text()+' on the phone. '
  $('qr').onerror=()=>{ $('qr').hidden=true }
  $('qr').src='qr'
  $('phone').hidden=false
  checkPhone()
  setInterval(checkPhone,1000)
}

// Keep the screen on while it shows the dots or the camera is running.
let awake
function stayAwake() {
  if (dotsOnly || split || externalDots || live) {
    awake ||= navigator.wakeLock?.request('screen').catch(()=>null)
  } else {
    awake?.then(lock=>lock?.release())
    awake=null
  }
}
// Browsers drop the lock when the page is hidden.
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) return
  awake=null
  stayAwake()
})

async function start() {
  $('fullscreen').hidden=!field.requestFullscreen
  try {
    trackers.set(640,await createTracker(640,360))
    trackers.set(360,await createTracker(360,640))
  } catch(e) {
    // The dots still work here, so this device can be the screen.
    $('badge').textContent=''
    $('blocked').hidden=false
    $('blocked').textContent=e.message
    message((touch ? 'Opened from another app? Open this page in your browser. ' : '')+'You can still show the dots here and run Air on another device.')
    return ui()
  }
  tracker=trackers.get(640)
  tracker.lost.then(()=>message('The graphics card stopped responding. Reload the page.'))
  demo()
  requestAnimationFrame(tick)
  connectPhone()
}

// How it works: a small simulation of light crossing a plume on its way to the camera.
// Positions in the picture, u and v, run from its centre in picture widths.
function explain() {
  const scene=$('scene'), seen=$('seen'), drawn=$('drawn')
  const ink='#162734', orange='#ff713c', deep='#c2410c', line='#c3ced6'
  const W=160, H=90, relief=new ImageData(W,H), small=document.createElement('canvas')
  small.width=W
  small.height=H
  const noise=Float32Array.from({length:W*H},()=>Math.random()-0.5)
  const dots=Array.from({length:2400},()=>[Math.random()-0.5,(Math.random()-0.5)*H/W])
  const flame=0.09, floor=0.4
  const sway=(h,t)=>h*(0.2*Math.sin(17*h-1.7*t)+0.13*Math.sin(38*h-3.1*t+1))
  const spread=h=>0.015+0.09*h
  // The three dots whose light is traced
  const traced=[[-0.09,0.18],[0.07,0.05],[-0.05,-0.09]]
  // Sideways shift in camera pixels. Light bends out of the hot core, so dots seem to move towards it.
  // It has further to drift when the heat is far from the dots.
  function bend(u,v,near,t) {
    const h=v*near+flame
    if (h<=0) return 0
    const q=(u*near-sway(h,t))/spread(h)
    return -1.2*(1-near)*Math.min(1,h/0.03)*q*Math.exp(-q*q/2)*(0.8+0.5*Math.sin(48*h-4.6*t+1.4*q))
  }
  // Match the canvas to its size on screen, then draw in CSS pixels.
  function prepare(canvas) {
    const ratio=devicePixelRatio, w=canvas.clientWidth, h=canvas.clientHeight, c=canvas.getContext('2d')
    if (canvas.width!==Math.round(w*ratio) || canvas.height!==Math.round(h*ratio)) {
      canvas.width=Math.round(w*ratio)
      canvas.height=Math.round(h*ratio)
    }
    c.setTransform(ratio,0,0,ratio,0,0)
    c.clearRect(0,0,w,h)
    return [c,w,h]
  }
  function drawCandle(c,x,top,bottom,r,fill) {
    c.fillStyle=fill || '#fff'
    c.strokeStyle=ink
    c.beginPath()
    c.ellipse(x,bottom,r,r*0.42,0,0,Math.PI)
    c.ellipse(x,top,r,r*0.42,0,Math.PI,2*Math.PI)
    c.closePath()
    c.fill()
    if (fill) return
    c.stroke()
    c.beginPath()
    c.ellipse(x,top,r,r*0.42,0,0,Math.PI)
    c.stroke()
  }
  function drawFlame(c,x,y,size,fill) {
    c.fillStyle=fill || orange
    c.beginPath()
    c.moveTo(x,y-2.6*size)
    c.bezierCurveTo(x+1.7*size,y-0.4*size,x+size,y+size,x,y+size)
    c.bezierCurveTo(x-size,y+size,x-1.7*size,y-0.4*size,x,y-2.6*size)
    c.fill()
  }
  // The candle as the camera sees it: larger when it is closer.
  function candleInView(c,w,h,near,fill) {
    const y=h/2+w*flame/near
    c.lineWidth=2
    drawCandle(c,w/2,y+0.035*w/near,2*h,0.05*w/near,fill)
    drawFlame(c,w/2,y,0.019*w/near,fill)
  }
  function drawScene(near,times,t) {
    const [c,w]=prepare(scene)
    // x runs from the camera to the screen, y across the screen, z up.
    const at=(x,y,z)=>[w*(0.13+0.56*x+0.36*y),w*(0.385-0.15*x+0.13*y-0.42*z)]
    const path=(points,close)=>{
      c.beginPath()
      for (const p of points) c.lineTo(...at(...p))
      if (close) c.closePath()
    }
    const disc=(p,radius,fill,stroke)=>{
      c.beginPath()
      c.arc(...at(...p),radius,0,7)
      if (fill) { c.fillStyle=fill; c.fill() }
      if (stroke) { c.strokeStyle=stroke; c.stroke() }
    }
    const foot=(x,y,radius,fill)=>{
      c.beginPath()
      c.ellipse(...at(x,y,-floor),w*radius,w*radius*0.42,0,0,7)
      c.fillStyle=fill
      c.fill()
    }
    c.lineCap=c.lineJoin='round'
    // The track the candle slides along
    c.strokeStyle=line
    c.lineWidth=2
    path([[0,0,-floor],[1,0,-floor]])
    c.stroke()
    // Screen
    foot(1,0,0.07,ink)
    c.strokeStyle=ink
    c.lineWidth=w*0.018
    path([[1,0,-floor],[1,0,-0.25]])
    c.stroke()
    const face=[[1,-0.5,0.28],[1,0.5,0.28],[1,0.5,-0.28],[1,-0.5,-0.28]]
    path(face,true)
    c.fillStyle='#fff'
    c.fill()
    c.fillStyle='#9aa7b0'
    for (const [y,z] of dots) {
      const [px,py]=at(1,y,z)
      c.fillRect(px,py,w*0.0032,w*0.0032)
    }
    c.lineWidth=w*0.009
    path(face,true)
    c.stroke()
    // Light from three dots
    c.lineWidth=Math.max(1.25,w*0.003)
    const rays=traced.map(([u,v])=>[u,v,u+bend(u,v,near,t)*times/140])
    for (const [u,v,moved] of rays) {
      c.setLineDash([2,6])
      c.strokeStyle=deep
      path([[near,moved*near,v*near],[1,moved,v]])
      c.stroke()
      c.setLineDash([])
      c.strokeStyle=ink
      path([[1,u,v],[near,moved*near,v*near]])
      c.stroke()
      disc([1,u,v],w*0.007,ink)
      disc([1,moved,v],w*0.012,null,deep)
    }
    // Candle and plume
    foot(near,0,0.034,'#1627342e')
    const [cx,base]=at(near,0,-floor)
    drawCandle(c,cx,at(near,0,-flame-0.04)[1],base,w*0.022)
    const heights=Array.from({length:30},(_,i)=>i/29*0.46)
    const side=k=>heights.map(h=>[near,sway(h,t)+k*1.5*spread(h),h-flame])
    const glow=c.createLinearGradient(0,at(near,0,-flame)[1],0,at(near,0,0.34)[1])
    glow.addColorStop(0,'#ff713cb0')
    glow.addColorStop(1,'#ff713c00')
    c.fillStyle=glow
    for (const k of [1,0.55]) {
      path([...side(-k),...side(k).reverse()],true)
      c.fill()
    }
    drawFlame(c,cx,at(near,0,-flame)[1],w*0.011)
    // The light reaches the camera, in front of the plume.
    c.strokeStyle=ink
    for (const [,v,moved] of rays) {
      path([[near,moved*near,v*near],[0,0,0]])
      c.stroke()
    }
    // Webcam, seen from behind
    foot(-0.03,0,0.036,ink)
    c.lineWidth=w*0.012
    path([[-0.03,0,-floor],[-0.03,0,0]])
    c.stroke()
    c.lineWidth=w*0.05
    for (let i=0;i<=8;i++) {
      c.strokeStyle=i<8 ? ink : '#3c4e5b'
      path([[-i*0.009,-0.07,0],[-i*0.009,0.07,0]])
      c.stroke()
    }
  }
  function drawSeen(near,times,t) {
    const [c,w,h]=prepare(seen), size=w/100
    c.fillStyle='#fff'
    c.fillRect(0,0,w,h)
    c.fillStyle='#111'
    // One camera pixel is 1/640 of the picture.
    for (const [u,v] of dots) c.fillRect((u+0.5+times*bend(u,v,near,t)/640)*w-size/2,h/2-v*w-size/2,size,size)
    candleInView(c,w,h,near)
    // The traced dots again: where each one is, and where the camera sees it.
    for (const [u,v] of traced) {
      const y=h/2-v*w, x=(u+0.5)*w, moved=x+times*bend(u,v,near,t)/640*w
      for (const [cx,radius,fill,stroke] of [[x,w*0.011,ink,'#fff'],[moved,w*0.02,null,'#fff'],[moved,w*0.02,null,deep]]) {
        c.beginPath()
        c.arc(cx,y,radius,0,7)
        c.lineWidth=stroke==='#fff' ? w*0.013 : w*0.006
        c.strokeStyle=stroke
        c.stroke()
        if (fill) { c.fillStyle=fill; c.fill() }
      }
    }
  }
  function drawResult(near,t) {
    for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
      const i=y*W+x
      relief.data.fill(128+130*bend((x+0.5)/W-0.5,(H/2-y-0.5)/W,near,t)+14*noise[i],i*4,i*4+3)
      relief.data[i*4+3]=255
    }
    small.getContext('2d').putImageData(relief,0,0)
    const [c,w,h]=prepare(drawn)
    c.imageSmoothingQuality='high'
    c.drawImage(small,0,0,w,h)
    // Where the candle hides the dots, there is nothing to measure.
    candleInView(c,w,h,near,'#2a2a2a')
  }
  const still=matchMedia('(prefers-reduced-motion: reduce)')
  let visible=false, last=0
  function draw(now) {
    const near=+$('near').value/100, times=+$('times').value, t=still.matches ? 2 : now/1000
    $('timesValue').value=times+'×'
    drawScene(near,times,t)
    drawSeen(near,times,t)
    drawResult(near,t)
  }
  function animate(now) {
    if (!visible) return
    if (now-last>30) {
      last=now
      draw(now)
    }
    if (!still.matches) requestAnimationFrame(animate)
  }
  new IntersectionObserver(([entry])=>{
    const start=entry.isIntersecting && !visible
    visible=entry.isIntersecting
    if (start) requestAnimationFrame(animate)
  }).observe(scene.closest('.how'))
  const redraw=()=>draw(performance.now())
  $('near').oninput=$('times').oninput=redraw
  still.onchange=()=>requestAnimationFrame(animate)
  window.addEventListener('resize',()=>{ if (visible) redraw() })
  // The candle can also be dragged in the picture. grip is where on the candle it was picked up.
  let grip=0
  const offset=e=>e.offsetX/scene.clientWidth-0.13-0.56*$('near').value/100
  const reach=e=>Math.abs(offset(e))<Math.max(0.045,24/scene.clientWidth)
  scene.onpointerdown=e=>{
    if (e.button || !reach(e)) return
    grip=offset(e)
    scene.setPointerCapture(e.pointerId)
  }
  scene.onpointermove=e=>{
    const held=scene.hasPointerCapture(e.pointerId)
    scene.style.cursor=held ? 'grabbing' : reach(e) ? 'grab' : ''
    if (!held) return
    $('near').value=+$('near').value+100*(offset(e)-grip)/0.56
    redraw()
  }
}

// Count visits on the hosted page, without cookies. Other copies of Air send nothing.
if (location.hostname==='air.sudolabs.nz') {
  const beacon=document.createElement('script')
  beacon.type='module'
  beacon.src='https://static.cloudflareinsights.com/beacon.min.js'
  beacon.dataset.cfBeacon='{"token":"457d29e2e25f4e668f2d6aa1093660b1"}'
  document.head.append(beacon)
}

window.addEventListener('hashchange',()=>location.reload())
if (dotsOnly) {
  document.title='Air dots'
  document.body.classList.add('dotsOnly')
  $('dotsBar').prepend($('dotSettings'))
  $('dotsBar').hidden=$('dots').hidden=$('dotSettings').hidden=false
  $('dotsFull').hidden=!document.documentElement.requestFullscreen
  $('dotsFull').onclick=$('dots').onclick=()=>document.documentElement.requestFullscreen?.()
  $('scale').oninput=drawPattern
  drawPattern()
  stayAwake()
} else {
  ui()
  start()
  explain()
}
