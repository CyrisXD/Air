# Air

See the air move, with a webcam and a screen of dots.

**Try it at [air.sudolabs.nz](https://air.sudolabs.nz)**

![Hot air streaming from a lighter and curling upwards, recorded in Air](images/plume.webp)

Air makes the heat rising from a cup of coffee, a candle or a lighter visible, live in your browser. There’s nothing to install, and video stays on your device.

| What you see | What Air sees |
| :---: | :---: |
| ![A lit candle in a glass on a desk](images/candle-eye.jpg) | ![A winding column of hot air rising from the same candle](images/candle-air.jpg) |

The Air pictures are real webcam recordings. That isn’t smoke, it’s light bending through warm air.

## What you need

- A computer with a screen to show the dots, or two screens
- A camera you can point at that screen: a USB webcam or a phone
- A browser with WebGPU: current Chrome or Edge, or Safari 26 or later
- Something hot

![A lighter held in front of a webcam that faces a screen of dots, with the lighter’s outline in Air on a second screen](images/setup.jpg)

## Use it

![The Air page, with a live picture on the left and four steps on the right](images/app.webp)

1. **Show the dots.** Use half of your screen, or a whole second one.
2. **Point a camera at them.** Prop it about an arm’s length away, so dots fill the picture.
3. **Calibrate.** Leave the camera still. Air remembers how the dots look in still air. When it’s showing the dots itself, it also tries a few dot sizes and keeps the one your camera sees best. Move **Dot size** yourself and it keeps yours.
4. **Add some heat.** Hold a hot drink, candle or lighter halfway between the camera and the dots. Keep flames away from the screen, and don’t leave them unattended.

If the picture goes dark or streaky, the camera or screen moved. Calibrate again.

**Only have a built-in camera?** Open the page with `#dots` at the end of its address on a TV or tablet, and point your laptop at that. Set the dot size there: small, but still sharp in the camera view.

**Using your phone as the camera?** Open the page there over https, and show the dots on your computer.

## Run it on your computer

Download this repository and open `index.html` in Chrome or Edge. That’s it.

To send clips from a phone on the same Wi-Fi, use the small local server instead. It needs Python 3:

```bash
python3 start.py
```

Then open http://127.0.0.1:8731. Install `qrencode` if you’d like a QR code for that page. Clips travel over your local network without encryption.

## How it works

Warm air bends light a little, so dots behind it seem to shift, often by less than a pixel. This is called background-oriented schlieren.

The best dot size depends on the camera: small dots blur away, and large ones leave patches with nothing to track. Calibrating picks the size with the strongest edges in the camera’s picture, then averages eight frames of still air as a reference. For every new frame, a WebGPU compute shader compares each patch of dots with the reference: a small search finds whole-pixel movement, then a least-squares fit finds the rest. Air removes overall camera drift and draws the sideways shift as light and shade.

| File | What it does |
| --- | --- |
| `index.html`, `style.css` | The page |
| `air.js` | Dots, camera, calibration, drawing and recording |
| `gpu.js` | The WebGPU tracker |
| `start.py`, `phone.html` | Optional local server and phone upload |

There’s no build step and there are no dependencies.

The hosted page counts visits with Cloudflare Web Analytics, without cookies. Copies you run or host yourself send nothing.

## Licence

[MIT](LICENSE)
