"use client";
import { useState } from "react";
import { Button } from "../ui";
import { adminRequest } from "./request";

export function LoginForm() {
  const [pending,setPending]=useState(false);
  const [issue,setIssue]=useState("");

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setIssue("");
    const data=new FormData(event.currentTarget);
    try {
      await adminRequest("/api/auth/admin/login",{method:"POST",body:{email:String(data.get("email")).trim(),password:String(data.get("password"))}});
      window.location.replace("/admin");
    } catch(error) {
      setIssue(error.message);
      setPending(false);
    }
  }

  return <main className="ta-root ta-login"><div className="ta-panel ta-login-panel">
    <div className="ta-brand">temuaku<span>.com</span></div>
    <h1>Masuk ke Admin</h1>
    <form className="ta-form" onSubmit={submit}>
      <label className="ta-field">Email<input required type="email" name="email" autoComplete="username" /></label>
      <label className="ta-field">Kata sandi<input required type="password" name="password" autoComplete="current-password" /></label>
      {issue && <p role="alert" className="ta-error-text">{issue}</p>}
      <Button variant="primary" type="submit" disabled={pending}>{pending?"Memeriksa…":"Masuk"}</Button>
    </form>
  </div></main>;
}
