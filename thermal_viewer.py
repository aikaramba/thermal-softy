#!/usr/bin/env python3
"""Live viewer for the Guide/Cypress (VID 04b4 PID f8f8) USB thermal camera on macOS.

How the camera works (reverse-engineered from the Windows app):
  * Video: a standard UVC device ("Video Control Interface"), 256x192, 2 bytes/pixel
    (advertised as UYVY, but really one little-endian 16-bit value per pixel).
  * Control: a USB CDC serial port (/dev/cu.usbmodem*) at 115200 8N1.
    Packets are 12 bytes:  55 AA 07 <page> <sub> <cmd> 00 00 <hi> <lo> <xor> F0
    where <xor> is the XOR of bytes 2..9. Querying a page uses cmd 0x80.
  * Output content (page 02 01, cmd 03): 2 = Y16 raw counts, 8 = TMP, in which each
    pixel is a signed temperature in 0.1 degC computed by the camera itself.

On start this script switches the camera to TMP mode (not saved to flash, so a
power cycle restores the default) and shows temperatures in degC.

Keys:
  c      cycle colormap          r   toggle rotate 180
  s      save PNG snapshot       a   save frame as .npy (degC, or raw counts with --raw)
  m      toggle min/max markers  f   freeze/unfreeze colour range
  q / Esc  quit
Mouse: hover to read the temperature under the cursor.
"""
import argparse
import datetime as dt
import glob
import shutil
import subprocess
import sys
import time

import cv2
import numpy as np

DEVICE = "Video Control Interface"
W, H = 256, 192
SCALE = 3
MODE_Y16, MODE_TMP = 2, 8
CMAPS = [
    ("inferno", cv2.COLORMAP_INFERNO),
    ("jet", cv2.COLORMAP_JET),
    ("hot", cv2.COLORMAP_HOT),
    ("turbo", cv2.COLORMAP_TURBO),
    ("gray", None),
]

mouse = (-1, -1)


def on_mouse(event, x, y, flags, param):
    global mouse
    mouse = (x // SCALE, y // SCALE)


# ---------------------------------------------------------------- serial control
def _packet(page, sub, cmd, value=0):
    b = bytearray([0x55, 0xAA, 0x07, page, sub, cmd, 0, 0, (value >> 8) & 0xFF, value & 0xFF, 0, 0xF0])
    for i in range(2, 10):
        b[10] ^= b[i]
    return bytes(b)


def find_port():
    ports = sorted(glob.glob("/dev/cu.usbmodem*"))
    return ports[0] if ports else None


def set_output_mode(port, mode):
    """Switch the camera's video content (2=Y16 raw, 8=temperature). Returns the mode read back."""
    import serial  # pyserial

    with serial.Serial(port, 115200, timeout=0.5) as s:
        s.reset_input_buffer()
        s.write(_packet(2, 1, 3, mode))
        time.sleep(0.5)
        s.reset_input_buffer()
        s.write(_packet(2, 1, 0x80))
        time.sleep(0.5)
        r = s.read(256)
    # reply contains an ack (55 AA 01 00 01 F0) followed by 55 AA 13 02 01 ...; byte 7 = content
    i = r.find(bytes([0x55, 0xAA, 0x13, 0x02, 0x01]))
    return r[i + 7] if i >= 0 and len(r) > i + 7 else None


# ---------------------------------------------------------------- video
def start_ffmpeg(device):
    ffmpeg = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error",
        "-f", "avfoundation", "-framerate", "30",
        "-video_size", f"{W}x{H}", "-pixel_format", "uyvy422",
        "-i", device,
        "-f", "rawvideo", "-",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, bufsize=W * H * 2 * 4)


def read_frame(proc):
    n = W * H * 2
    buf = proc.stdout.read(n)
    if buf is None or len(buf) < n:
        return None
    return np.frombuffer(buf, "<i2").reshape(H, W)


def render(data, celsius, cmap, markers, rotate, fixed_range):
    if rotate:
        data = data[::-1, ::-1]
    lo, hi = fixed_range or np.percentile(data, [0.5, 99.5])
    hi = max(hi, lo + (0.5 if celsius else 1))
    g = np.clip((data - lo) / (hi - lo) * 255, 0, 255).astype(np.uint8)
    img = cv2.cvtColor(g, cv2.COLOR_GRAY2BGR) if cmap is None else cv2.applyColorMap(g, cmap)
    img = cv2.resize(img, (W * SCALE, H * SCALE), interpolation=cv2.INTER_CUBIC)

    fmt = (lambda v: f"{v:.1f}C") if celsius else (lambda v: f"{int(v)}")
    if markers:
        for idx, col in ((np.argmax(data), (0, 0, 255)), (np.argmin(data), (255, 128, 0))):
            y, x = divmod(int(idx), W)
            p = (x * SCALE, y * SCALE)
            cv2.drawMarker(img, p, col, cv2.MARKER_CROSS, 18, 2)
            cv2.putText(img, fmt(data[y, x]), (p[0] + 8, p[1] - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 2, cv2.LINE_AA)
            cv2.putText(img, fmt(data[y, x]), (p[0] + 8, p[1] - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.5, col, 1, cv2.LINE_AA)

    mx, my = mouse
    text = f"min {fmt(data.min())}  max {fmt(data.max())}  avg {fmt(data.mean())}"
    if 0 <= mx < W and 0 <= my < H:
        text += f"   cursor {fmt(data[my, mx])}"
        cv2.circle(img, (mx * SCALE, my * SCALE), 4, (255, 255, 255), 1)
    if fixed_range:
        text += "   [range locked]"
    cv2.rectangle(img, (0, 0), (img.shape[1], 22), (0, 0, 0), -1)
    cv2.putText(img, text, (6, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
    return img, data


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--device", default=DEVICE, help="AVFoundation device name or index")
    ap.add_argument("--port", default=None, help="camera serial port (default: first /dev/cu.usbmodem*)")
    ap.add_argument("--raw", action="store_true", help="show raw Y16 sensor counts instead of degC")
    args = ap.parse_args()

    celsius = not args.raw
    port = args.port or find_port()
    if port:
        want = MODE_TMP if celsius else MODE_Y16
        try:
            got = set_output_mode(port, want)
            print(f"camera output mode on {port}: {got} (wanted {want})")
            if got != want and celsius:
                print("warning: camera did not confirm temperature mode; values may be raw counts", file=sys.stderr)
        except Exception as e:  # noqa: BLE001
            print(f"warning: could not talk to camera serial port {port}: {e}", file=sys.stderr)
    else:
        print("warning: camera serial port not found; showing whatever the camera outputs", file=sys.stderr)

    proc = start_ffmpeg(args.device)
    win = "Thermal camera"
    cv2.namedWindow(win)
    cv2.setMouseCallback(win, on_mouse)
    ci, markers, rotate, fixed_range = 0, True, False, None
    shown = None
    try:
        while True:
            raw = read_frame(proc)
            if raw is None:
                print("No frame from camera (is it plugged in / camera permission granted?)", file=sys.stderr)
                break
            data = raw.astype(np.float32) / 10.0 if celsius else raw.astype(np.float32)
            img, shown = render(data, celsius, CMAPS[ci][1], markers, rotate, fixed_range)
            cv2.imshow(win, img)
            k = cv2.waitKey(1) & 0xFF
            stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
            if k in (ord("q"), 27):
                break
            elif k == ord("c"):
                ci = (ci + 1) % len(CMAPS)
                print("colormap:", CMAPS[ci][0])
            elif k == ord("m"):
                markers = not markers
            elif k == ord("r"):
                rotate = not rotate
            elif k == ord("f"):
                fixed_range = None if fixed_range else tuple(np.percentile(shown, [0.5, 99.5]))
            elif k == ord("s"):
                cv2.imwrite(f"thermal_{stamp}.png", img)
                print("saved", f"thermal_{stamp}.png")
            elif k == ord("a"):
                name = f"thermal_{'celsius' if celsius else 'raw'}_{stamp}.npy"
                np.save(name, shown)
                print("saved", name)
    finally:
        proc.kill()
        cv2.destroyAllWindows()


if __name__ == "__main__":
    main()
