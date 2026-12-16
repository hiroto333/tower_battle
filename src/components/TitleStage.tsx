"use client";

import { useEffect, useRef } from "react";
import { stickers } from "@/lib/assets";
import { spawnHeight, STEP, Tower } from "@/lib/physics";
import { fitCanvas, loadImages, Renderer } from "@/lib/render";

const COUNT = 7;

/** タイトルの背景。ステッカーが順に降ってきて積み上がる */
export default function TitleStage({ desktop }: { desktop: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tower = new Tower(stickers);
    const order = stickers.map((_, i) => i).sort(() => Math.random() - 0.5);
    let dropped = 0;
    let moving = false;
    let frame = 0;
    let carry = 0;
    let last = performance.now();
    let active = true;

    const advance = () => {
      if (!moving) {
        if (dropped >= COUNT) return false;
        const id = order[dropped % order.length];
        const x = [-1.5, 1.4, 0, -1, 1, 0.3, -0.3][dropped];
        tower.add(id, [x, spawnHeight(tower.top(), stickers[id]), 0]);
        dropped++;
        moving = true;
      }
      const state = tower.step();
      if (state === "fell") dropped = COUNT;
      if (state !== "moving") moving = false;
      return true;
    };

    loadImages(stickers).then(
      (images) => {
        if (!active) return;
        const renderer = new Renderer(ctx, stickers, images);
        if (still) while (advance());
        const loop = (now: number) => {
          frame = requestAnimationFrame(loop);
          const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
          last = now;
          for (carry += dt; carry >= STEP; carry -= STEP) advance();
          const { width, height } = fitCanvas(canvas, ctx);
          const inset = { top: 0, bottom: desktop ? height * 0.2 : 70 };
          renderer.draw({ tower, reach: 0, inset }, width, height, dt);
        };
        frame = requestAnimationFrame(loop);
      },
      () => {},
    );
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [desktop]);

  return <canvas ref={ref} className="title-stage" aria-hidden="true" />;
}
