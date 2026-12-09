package main

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// Two squares in the seed page, CSS pixels. Match both extents at the reported
// pixel ratio before accepting the translation: a tab thumbnail isn't a viewport.
var marks = [2]image.Point{{X: 40, Y: 120}, {X: 200, Y: 100}}

const side = 24

func measure(img image.Image, c calibration) (calibration, bool) {
	b := img.Bounds()
	ratio := int(c.DPR)
	if ratio <= 0 || float64(ratio) != c.DPR || b.Dx() != int(c.Width)*ratio {
		return c, false
	}
	var boxes [2]image.Rectangle
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			r, g, bl, _ := img.At(x, y).RGBA()
			var n int
			switch {
			case r > 60000 && g < 14000 && bl > 60000:
				n = 0
			case r < 14000 && g > 60000 && bl > 60000:
				n = 1
			default:
				continue
			}
			boxes[n] = boxes[n].Union(image.Rect(x, y, x+1, y+1))
		}
	}
	for n, box := range boxes {
		if box.Dx() != side*ratio || box.Dy() != side*ratio {
			return c, false
		}
		dx := float64(box.Min.X)/c.DPR - float64(marks[n].X)
		dy := float64(box.Min.Y)/c.DPR - float64(marks[n].Y)
		if n == 0 {
			c.X, c.Y = dx, dy
		} else {
			if dx != c.X {
				return c, false
			}
			c.Height = float64(box.Max.Y)/c.DPR + float64(marks[n].Y) - c.Y
		}
	}
	return c, true
}
func (d *device) calibrate(c calibration) (calibration, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	dir, err := os.MkdirTemp("", "playwright-ios-")
	if err != nil {
		return c, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "screen.png")
	for ctx.Err() == nil {
		out, err := exec.CommandContext(ctx, "xcrun", "simctl", "io", d.udid, "screenshot", "--type=png", path).CombinedOutput()
		if err != nil {
			return c, fmt.Errorf("Simulator screenshot: %w: %s", err, out)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return c, err
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return c, err
		}
		if v, ok := measure(img, c); ok {
			return v, nil
		}
	}
	return c, fmt.Errorf("calibration marks not visible at native scale %+v", c)
}
