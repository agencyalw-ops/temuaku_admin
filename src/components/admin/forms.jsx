"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { FileUp } from "lucide-react";
import { Button } from "./ui";

const typeFor = { email: "email", number: "number", date: "date", datetime: "datetime-local", password: "password", url: "url" };

export function ManagedForm({ fields, schema, defaults, submit, submitLabel = "Simpan", cancel, className = "" }) {
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = useForm({ defaultValues: defaults });
  const [issue, setIssue] = useState("");
  return <form className={"ta-form " + className} noValidate onSubmit={handleSubmit(async (values) => {
    setIssue("");
    const parsed = schema.safeParse(values);
    if (!parsed.success) {
      for (const error of parsed.error.issues) {
        if (error.path.length) setError(error.path[0], { message: error.message });
        else setIssue(error.message);
      }
      return;
    }
    try {
      const issue = await submit(parsed.data);
      if (issue) setIssue(issue);
    } catch (error) {
      setIssue(error.message ?? "Perubahan belum dapat disimpan.");
      for (const [key, message] of Object.entries(error.fields ?? {})) {
        if (fields.some(field => field.key === key)) setError(key, { message });
      }
    }
  })}>
    <div className="ta-form-grid">{fields.map(({ key, label, type, choices, note, wide }) => {
      const error = errors[key]?.message;
      const control = register(key);
      const attributes = { ...control, "aria-invalid": !!error, "aria-describedby": error ? key + "-error" : undefined };
      return <label className={"ta-field" + (wide ? " ta-field-wide" : "") + (type === "check" ? " ta-field-check" : "")} key={key}>
        <span>{label}</span>
        {type === "textarea" ? <textarea rows={3} {...attributes} />
          : type === "select" ? <select {...attributes}>{choices.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select>
          : type === "multiple" ? (choices.length ? <select multiple size={Math.max(3, Math.min(6, choices.length))} {...attributes}>{choices.map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select>
            : <span className="ta-muted">Belum ada pilihan.</span>)
          : <input type={type === "check" ? "checkbox" : typeFor[type] ?? "text"} {...attributes} />}
        {note && <small>{note}</small>}{error && <span className="ta-error-text" id={key + "-error"}>{error}</span>}
      </label>;
    })}</div>
    {issue && <p role="alert" className="ta-error-text">{issue}</p>}
    <div className="ta-form-actions">{cancel && <Button onClick={cancel}>Batal</Button>}<Button type="submit" variant="primary" disabled={isSubmitting}>{isSubmitting ? "Memproses…" : submitLabel}</Button></div>
  </form>;
}

export function FileUpload({ label, accept, files = [], multiple, onChange, note, disabled }) {
  return <label className="ta-file">
    <FileUp size={20} aria-hidden="true" /><strong>{label}</strong><span>{files.length ? files.join(", ") : note ?? "Pilih file dari perangkat"}</span>
    <input type="file" disabled={disabled} accept={accept} multiple={multiple} onChange={(event) => {
      const selection = [...event.target.files];
      event.target.value = "";
      if (selection.length) onChange(selection);
    }} />
  </label>;
}

export const field = (key, label, type, extra) => ({ key, label, type, ...extra });
