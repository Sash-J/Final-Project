import React, { useEffect } from "react";
import "./ComingSoon.css";

// The whole public site while it's under wraps: one muted, looping reel and a "coming soon" line.
// No links, no login, no API calls.
export default function ComingSoon() {
  useEffect(() => {
    document.title = "Vision Division · Coming soon";
  }, []);

  return (
    <main className="cs">
      <video
        className="cs-video"
        src="/building/videos/home-coming-soon.mp4"
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden="true"
      />
      <h1 className="cs-text">Coming soon</h1>
    </main>
  );
}
