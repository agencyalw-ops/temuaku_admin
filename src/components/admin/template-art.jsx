import { date } from "@/lib/admin/format";

export function TemplateArt({ template, cover = false }) {
  const couple = template.couple?.join(" & ") || template.name;

  return (
    <div className="ta-template-art" data-motif={template.motif}>
      <span className="ta-template-art-frame" aria-hidden="true" />
      <div className="ta-template-art-copy" data-cover={cover}>
        <span>{cover ? "The Wedding of" : template.occasion}</span>
        <strong>{cover ? couple : template.name}</strong>
        <span>{cover ? date(template.date) : "Temuaku Studio"}</span>
      </div>
    </div>
  );
}
