#!/usr/bin/env python3
"""Read a Thermal Studio raw recording (.thraw) into numpy arrays.

    from read_thraw import read_thraw
    for block in read_thraw("rec.thraw"):
        print(block["kind"], block["frames"].shape)   # (n, height, width)
        temps = block["frames"] / 10.0 if block["kind"] == "tmp" else None

Command line: python3 read_thraw.py rec.thraw  -> prints a summary.
Format: see app/src/main/recording.ts.
"""
import struct
import sys

import numpy as np

KINDS = {0: "y8", 1: "y16", 2: "tmp"}


def read_thraw(path):
    data = open(path, "rb").read()
    pos, blocks = 0, []
    while pos + 32 <= len(data):
        magic, ver, w, h, kind, bpp, start = struct.unpack_from("<4sHHHBBd", data, pos)
        if magic != b"THRW":
            raise ValueError(f"bad header at {pos}")
        pos += 32
        frame_bytes = w * h * bpp
        dtype = np.uint8 if bpp == 1 else np.int16
        times, frames = [], []
        while pos + 8 + frame_bytes <= len(data) and data[pos:pos + 4] != b"THRW":
            (t,) = struct.unpack_from("<d", data, pos)
            pos += 8
            frames.append(np.frombuffer(data, dtype, w * h, pos).reshape(h, w))
            times.append(t)
            pos += frame_bytes
        blocks.append({"kind": KINDS[kind], "width": w, "height": h, "start": start,
                       "times_ms": np.array(times), "frames": np.array(frames)})
    return blocks


if __name__ == "__main__":
    for b in read_thraw(sys.argv[1]):
        n = len(b["frames"])
        dur = (b["times_ms"][-1] - b["times_ms"][0]) / 1000 if n > 1 else 0
        extra = ""
        if b["kind"] == "tmp" and n:
            extra = f", {b['frames'].min() / 10:.1f}..{b['frames'].max() / 10:.1f} degC"
        print(f"{b['kind']} {b['width']}x{b['height']}: {n} frames, {dur:.1f} s, {n / dur if dur else 0:.1f} fps{extra}")
