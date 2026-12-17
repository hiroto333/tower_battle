"use client";

import { useEffect, useRef, useState } from "react";
import {
  getBgmVolume,
  getSeVolume,
  isMuted,
  playSound,
  setBgmVolume,
  setMuted,
  setSeVolume,
} from "@/lib/sound";
import { SoundIcon } from "./icons";

export default function SoundControl() {
  const [open, setOpen] = useState(false);
  const [muted, setMutedState] = useState(false);
  const [bgm, setBgmState] = useState(45);
  const [se, setSeState] = useState(100);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setMutedState(isMuted());
    setBgmState(Math.round(getBgmVolume() * 100));
    setSeState(Math.round(getSeVolume() * 100));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    addEventListener("pointerdown", onPointerDown);
    addEventListener("keydown", onKeyDown);
    return () => {
      removeEventListener("pointerdown", onPointerDown);
      removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const silent = muted || (bgm === 0 && se === 0);

  return (
    <div ref={rootRef} className="sound-control">
      <button
        type="button"
        className="round sound"
        aria-label="音量設定"
        aria-expanded={open}
        title="音量設定"
        onClick={() => setOpen((prev) => !prev)}
      >
        <SoundIcon muted={silent} />
      </button>

      {open && (
        <div className="sound-panel" role="dialog" aria-label="音量設定">
          <label className="volume-row">
            <span>
              BGM<b>{muted ? 0 : bgm}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={muted ? 0 : bgm}
              onChange={(e) => {
                const v = Number(e.target.value);
                setBgmState(v);
                setBgmVolume(v / 100);
                if (v > 0 && muted) setMutedState(false);
              }}
            />
          </label>
          <label className="volume-row">
            <span>
              効果音<b>{muted ? 0 : se}%</b>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={muted ? 0 : se}
              onChange={(e) => {
                const v = Number(e.target.value);
                setSeState(v);
                setSeVolume(v / 100);
                if (v > 0 && muted) setMutedState(false);
              }}
              onPointerUp={() => playSound("rotate")}
              onKeyUp={() => playSound("rotate")}
            />
          </label>
          <button
            type="button"
            className="plain mute-toggle"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              setMutedState(next);
            }}
          >
            {muted ? "ミュート解除" : "すべてミュート"}
          </button>
        </div>
      )}
    </div>
  );
}
