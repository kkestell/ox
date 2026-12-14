// Benchmark only, in this single-window process. GPUI's profiler returns
// after submission. MTLDrawable reports the display timestamp (zero if skipped).
#import <QuartzCore/QuartzCore.h>
#import <Metal/Metal.h>
#import <objc/runtime.h>

static id<CAMetalDrawable> (*original)(id, SEL);
static struct {
    size_t phase, step, first, last, bytes, visible, output;
    double start;
} frame;

void ox_begin(size_t phase, size_t step) {
    frame.phase = phase;
    frame.step = step;
    frame.start = CACurrentMediaTime();
    if (phase == 4) printf("5 %zu 0 0 0 0 0 %.8f 0 0\n", step, frame.start);
}

void ox_output(size_t bytes) { frame.output = bytes; }

void ox_row(size_t row, size_t bytes, size_t visible) {
    if (!frame.first || frame.first > row) frame.first = row;
    if (frame.last < row) frame.last = row;
    frame.bytes += bytes;
    frame.visible += visible;
}

static id<CAMetalDrawable> next(id layer, SEL cmd) {
    id<CAMetalDrawable> drawable = original(layer, cmd);
    const double acquired = CACurrentMediaTime();
    const typeof(frame) f = frame;
    frame.first = frame.last = frame.bytes = frame.visible = frame.output = 0;
    if (f.phase) {
        [drawable addPresentedHandler:^(id<MTLDrawable> d) {
            printf("%zu %zu %zu %zu %zu %zu %zu %.8f %.8f %.8f\n",
                f.phase, f.step, f.first, f.last, f.bytes, f.visible, f.output,
                f.start, acquired, d.presentedTime);
            fflush(stdout);
        }];
    }
    return drawable;
}

void ox_measure(void) {
    Method method = class_getInstanceMethod(CAMetalLayer.class, @selector(nextDrawable));
    original = (void *)method_setImplementation(method, (IMP)next);
}
