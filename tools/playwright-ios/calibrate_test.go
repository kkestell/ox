package main

import (
	"image"
	"image/color"
	"image/draw"
	"testing"
)

func TestMeasureNativeViewport(t *testing.T) {
	// Seed pageshow saw a full-height screen, but the toolbar now covers both ends.
	seed := calibration{Width: 300, Height: 600, DPR: 2}
	img := image.NewRGBA(image.Rect(0, 0, 600, 1200))
	a := image.Rect(80, 300, 128, 348)
	b := image.Rect(400, 900, 448, 948)
	fill := func(r image.Rectangle, c color.Color) {
		draw.Draw(img, r, image.NewUniform(c), image.Point{}, draw.Src)
	}
	fill(a, color.RGBA{255, 0, 255, 255})
	fill(b, color.RGBA{0, 255, 255, 255})
	got, ok := measure(img, seed)
	if !ok || got.X != 0 || got.Y != 30 || got.Height != 544 {
		t.Fatalf("native calibration: %+v, visible=%v", got, ok)
	}
	fill(image.Rect(400, 900, 448, 901), color.Black)
	if _, ok = measure(img, seed); ok {
		t.Fatal("accepted occluded marker")
	}
}
