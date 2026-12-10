// image and video. Video with cues: arriving seeks to cues[cue] and pauses; a step to a higher cue
// plays from the current time to that cue and pauses there; a step to a lower cue seeks at once.

import { defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";
import { clock, playOnClock, setBusy, type CapturePlayback } from "@/core/capture";
import { useSlide } from "@/core/slide";
import { scheduler, type FrameTask } from "@/core/tween";
import { elementProps, messageOf } from "./common";

function shortSrc(src: string): string {
  return src.startsWith("data:") ? `${src.slice(0, 30)}...` : src;
}

export const ImageElement = defineComponent({
  name: "SkImage",
  props: elementProps<"image">(),
  setup(props) {
    const img = ref<HTMLImageElement | null>(null);
    onMounted(() => {
      const element = img.value;
      if (!element) return;
      props.ctx.waitFor?.(
        element.decode().catch(() => {
          props.ctx.report("error", `image ${shortSrc(props.props.src)} could not be loaded`);
        }),
      );
    });
    return () =>
      h("img", {
        class: "sk-image",
        ref: img,
        src: props.props.src,
        alt: props.props.alt,
        decoding: "async",
        draggable: false,
        style: { objectFit: props.props.fit },
      });
  },
});

export const VideoElement = defineComponent({
  name: "SkVideo",
  props: elementProps<"video">(),
  setup(props) {
    const ctx = props.ctx;
    const slide = useSlide();
    const video = ref<HTMLVideoElement | null>(null);
    let cue = props.props.cue;
    let failed = false;
    /** Plays to a cue time, then pauses there. */
    let target = -1;
    /**
     * A cue playback in real time is busy until it reaches its cue (contract section 10): `advance`
     * waits for it, as for a step. Its end is the clock time the cue is due at, moved on each frame
     * while the video lags (buffering), so the wait starts once it has really ended.
     */
    const playing = {};
    const due = (element: HTMLVideoElement) => clock.now() + (Math.max(0, target - element.currentTime) * 1000) / (element.playbackRate || 1);
    const stopper: FrameTask = {
      frame: () => {
        const element = video.value;
        if (!element || target < 0) return false;
        if (element.currentTime >= target - 0.02 || element.ended) {
          element.pause();
          element.currentTime = target;
          target = -1;
          setBusy(playing, false);
          return false;
        }
        setBusy(playing, true, due(element));
        return true;
      },
    };

    const cues = () => props.props.cues;

    /** A playback on the capture clock (?capture=1): paused, seeked every frame. */
    let onClock: CapturePlayback | null = null;

    function stopPlaying(): void {
      target = -1;
      setBusy(playing, false);
      scheduler.remove(stopper);
      onClock?.stop();
      onClock = null;
      video.value?.pause();
    }

    /** Seek to a time; resolves when seeked (or at once when already there, or on error). */
    function seek(time: number): Promise<void> {
      const element = video.value;
      if (!element || failed) return Promise.resolve();
      return new Promise((done) => {
        const go = () => {
          if (Math.abs(element.currentTime - time) < 1e-3 && element.readyState >= 2) return done();
          element.addEventListener("seeked", () => done(), { once: true });
          element.currentTime = time;
        };
        if (element.readyState >= 1) go();
        else {
          element.addEventListener("loadedmetadata", go, { once: true });
          element.addEventListener("error", () => done(), { once: true });
        }
      });
    }

    function toCue(index: number, how: "seek" | "play"): void {
      const list = cues();
      if (!list.length) return;
      const time = list[Math.max(0, Math.min(list.length - 1, index))];
      const element = video.value;
      if (!element) return;
      stopPlaying();
      if (how === "seek" || slide.shot) {
        ctx.waitFor?.(seek(time));
        return;
      }
      if (clock.manual) {
        onClock = playOnClock(element, { from: element.currentTime, to: time, loop: false });
        return;
      }
      target = time;
      setBusy(playing, true, due(element));
      element.play().then(
        () => scheduler.add(stopper),
        () => {
          // autoplay refused (no user gesture): show the cue frame instead
          target = -1;
          setBusy(playing, false);
          void seek(time);
        },
      );
    }

    ctx.onPatch((patch) => {
      if (patch.prop !== "cue") return false;
      const next = typeof patch.to === "number" ? patch.to : 0;
      const previous = cue;
      cue = next;
      if (patch.direction === "set" || next <= previous) toCue(next, "seek");
      else toCue(next, "play");
      return true;
    });

    ctx.onSlideEnter(() => {
      const element = video.value;
      if (!element) return;
      if (cues().length) toCue(cue, "seek");
      else if (props.props.autoplay && !slide.shot) {
        if (clock.manual) onClock = playOnClock(element, { from: element.currentTime, to: null, loop: props.props.loop, busy: false });
        else element.play().catch(() => undefined);
      }
    });
    ctx.onSlideLeave(() => stopPlaying());

    onMounted(() => {
      const element = video.value;
      if (!element) return;
      const ready = new Promise<void>((done) => {
        element.addEventListener("loadeddata", () => done(), { once: true });
        element.addEventListener(
          "error",
          () => {
            failed = true;
            ctx.report("error", `video ${shortSrc(props.props.src)} could not be loaded${element.error ? `: ${messageOf(element.error.message)}` : ""}`);
            done();
          },
          { once: true },
        );
      });
      ctx.waitFor?.(ready);
      if (cues().length) ctx.waitFor?.(seek(cues()[Math.max(0, Math.min(cues().length - 1, cue))]));
    });
    onBeforeUnmount(stopPlaying);

    return () => {
      const p = props.props;
      return h("video", {
        class: "sk-video",
        ref: video,
        src: p.src,
        muted: p.muted,
        loop: !p.cues.length && p.loop,
        controls: p.controls,
        playsinline: true,
        preload: "auto",
        style: { objectFit: p.fit },
      });
    };
  },
});
