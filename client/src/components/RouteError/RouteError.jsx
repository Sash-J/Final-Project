import React, { useEffect } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router-dom";
import { hideSplash } from "../../utils/splash";

// Shown by the router instead of its developer error screen when a route throws while rendering.
export default function RouteError() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;

  if (error && !notFound) console.error(error);

  // never leave the loading screen covering the error
  useEffect(() => { hideSplash(); }, []);

  const box = {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 24,
    textAlign: "center",
    background: "#000",
    color: "#ecebe7",
  };
  const btn = {
    padding: "12px 22px",
    borderRadius: 99,
    border: "1px solid rgba(236, 235, 231, 0.4)",
    background: "transparent",
    color: "inherit",
    cursor: "pointer",
    textDecoration: "none",
    font: "inherit",
  };

  return (
    <main style={box} role="alert">
      <h1 style={{ margin: 0, fontSize: 28, fontWeight: 400 }}>
        {notFound ? "Page not found" : "Something went wrong"}
      </h1>
      <p style={{ margin: 0, maxWidth: 440, color: "rgba(236, 235, 231, 0.6)", lineHeight: 1.5 }}>
        {notFound
          ? "The page you're looking for doesn't exist."
          : "This page couldn't load. Try reloading it; if it keeps happening, restart your browser."}
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        {!notFound && (
          <button type="button" style={btn} onClick={() => window.location.reload()}>
            Reload
          </button>
        )}
        <a href="/" style={btn}>Go to home page</a>
      </div>
    </main>
  );
}
