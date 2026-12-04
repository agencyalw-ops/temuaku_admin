"use client";

import Image from "next/image";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useRef, useState } from "react";
import { adminHref } from "@/lib/admin/config";
import { ActionLink, IconButton } from "./ui";
import { TemplateArt } from "./template-art";

export function AdminCollectionGallery({ templates, live = false }) {
  const total = templates.length;
  const half = Math.floor(total / 2);
  const [index, setIndex] = useState(0);
  const gesture = useRef(null);
  const lastSwipe = useRef(0);
  const active = templates[index];

  function move(offset) {
    setIndex((current) => (current + offset + total) % total);
  }

  function endSwipe(event) {
    if (!gesture.current) return;
    const { clientX, clientY } = event.changedTouches[0];
    const horizontal = clientX - gesture.current.x;
    const vertical = clientY - gesture.current.y;
    gesture.current = null;
    if (Math.abs(horizontal) > 35 && Math.abs(horizontal) > Math.abs(vertical) * 1.3) {
      lastSwipe.current = Date.now();
      move(horizontal > 0 ? -1 : 1);
    }
  }

  return (
    <div className="ta-gallery" role="group" aria-label="Pratinjau tujuh template unggulan"
      onKeyDown={(event) => {
        if (event.target.matches("input") || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <div className="ta-gallery-stage"
        onTouchStart={(event) => {
          const first = event.touches[0];
          gesture.current = event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : null;
        }}
        onTouchEnd={endSwipe}
        onTouchCancel={() => { gesture.current = null; }}>
        {templates.map((template, position) => {
          const offset = (position - index + half + total) % total - half;
          return (
            <button type="button" key={template.id} className="ta-gallery-card" aria-label={template.name}
              aria-current={position === index ? "true" : undefined} tabIndex={position === index ? 0 : -1}
              style={{ "--ta-offset": offset, "--ta-distance": Math.abs(offset), zIndex: total - Math.abs(offset) }}
              onClick={(event) => {
                if (event.detail === 0 || Date.now() - lastSwipe.current > 400) setIndex(position);
              }}>
              {live ? (template.thumbnailUrl ? <Image src={template.thumbnailUrl} alt="" fill unoptimized sizes="240px" /> : <strong>{template.name}</strong>) : <TemplateArt template={template} />}
            </button>
          );
        })}
      </div>
      <div className="ta-gallery-controls">
        <IconButton aria-label="Template sebelumnya" onClick={() => move(-1)}><ArrowLeft size={17} aria-hidden="true" /></IconButton>
        <input type="range" min="0" max={total - 1} value={index} aria-label="Pilih slide koleksi"
          aria-valuetext={(index + 1) + " dari " + total + ": " + active.name} onChange={(event) => setIndex(Number(event.target.value))} />
        <IconButton aria-label="Template berikutnya" onClick={() => move(1)}><ArrowRight size={17} aria-hidden="true" /></IconButton>
      </div>
      <div className="ta-gallery-caption">
        <span aria-live="polite">{index + 1} / {total} · {active.name}</span>
        <ActionLink href={adminHref("templates", active.id)}>Lihat detail template</ActionLink>
      </div>
    </div>
  );
}
