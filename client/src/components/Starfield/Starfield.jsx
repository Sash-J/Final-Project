import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

// The starfield sits behind every dashboard page, under dozens of backdrop-filter (frosted glass) panels.
// Each repaint of this canvas forces the browser to recompute every one of those blurs, so it is kept cheap:
// - redrawn at most ~30 times a second (the stars drift a fraction of a pixel per frame; on 120/144 Hz
//   screens an uncapped loop would repaint the whole page's glass 4-5x more often for no visible gain),
// - a capped backing-store resolution (tiny soft dots look the same at 1.5x as at 2-3x),
// - all stars drawn as one path with one fill instead of one fill per star,
// - paused while the tab is hidden, and a single still frame for users who prefer reduced motion.
const FRAME_MS = 1000 / 30;
const MAX_DPR = 1.5;

export default function Starfield() {
  const canvasRef = useRef(null);
  const [isLightTheme, setIsLightTheme] = useState(false);
  const location = useLocation();
  const isHomePage = location.pathname === "/";

  useEffect(() => {
    // Check initial state on mount
    setIsLightTheme(document.body.classList.contains("light-theme"));

    // Track theme changes on body
    const checkTheme = () => {
      setIsLightTheme(document.body.classList.contains("light-theme"));
    };

    const observer = new MutationObserver(checkTheme);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const light = isLightTheme && !isHomePage;
    const bg = light ? "#ffffff" : "#020407ff";
    const starColor = light ? "rgba(60, 60, 65, 0.8)" : "rgba(255, 255, 255, 0.8)";

    let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    let width = window.innerWidth;
    let height = window.innerHeight;
    let animationFrameId = 0;
    let lastDraw = 0;
    let lastSpawn = performance.now();

    const isMobile = width < 768;
    const densityMultiplier = isMobile ? 0.4 : 1;

    const layers = [
      { count: Math.floor(80 * densityMultiplier), speed: 0.06, size: 0.8 },
      { count: Math.floor(50 * densityMultiplier), speed: 0.1, size: 1.2 },
      { count: Math.floor(30 * densityMultiplier), speed: 0.15, size: 1.6 },
    ];

    let stars = [];
    let shootingStars = [];

    function initStars() {
      stars = [];
      layers.forEach((layer) => {
        for (let i = 0; i < layer.count; i++) {
          stars.push({
            radius: (Math.random() * Math.max(width, height)) / 2,
            angle: Math.random() * Math.PI * 2,
            // radians per millisecond: the original per-frame speed, assuming 60 frames a second
            speed: (layer.speed * 0.0015 * 60) / 1000,
            size: layer.size,
          });
        }
      });
    }

    function createShootingStar() {
      shootingStars.push({
        x: Math.random() * width,
        y: 0,
        length: Math.random() * 50 + 30,
        speed: Math.random() * 1 + 2, // px per 60 Hz frame
        life: 0,
        maxLife: 160, // 60 Hz frames
      });
    }

    function draw(elapsed) {
      // elapsed: ms since the previous frame, so the motion speed is independent of the frame rate
      const steps = elapsed / (1000 / 60);
      const cx = width / 2;
      const cy = height / 2;

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = starColor;
      ctx.beginPath();
      for (let i = 0; i < stars.length; i++) {
        const star = stars[i];
        star.angle += star.speed * elapsed;
        const x = cx + Math.cos(star.angle) * star.radius;
        const y = cy + Math.sin(star.angle) * star.radius;
        ctx.moveTo(x + star.size, y);
        ctx.arc(x, y, star.size, 0, Math.PI * 2);
      }
      ctx.fill();

      if (!shootingStars.length) return;
      ctx.lineWidth = isMobile ? 0.8 : 1;
      ctx.shadowColor = light ? "rgba(80, 80, 85, 0.5)" : "white";
      ctx.shadowBlur = isMobile ? 4 : 10;
      for (const s of shootingStars) {
        s.x += s.speed * steps;
        s.y += s.speed * steps;
        s.life += steps;
        const opacity = Math.pow(Math.max(0, 1 - s.life / s.maxLife), 3);
        ctx.strokeStyle = light ? `rgba(80, 80, 85, ${opacity})` : `rgba(255, 255, 255, ${opacity})`;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - s.length, s.y - s.length);
        ctx.stroke();
      }
      ctx.shadowBlur = 0; // reset shadow
      shootingStars = shootingStars.filter((s) => s.life < s.maxLife);
    }

    function frame(now) {
      animationFrameId = requestAnimationFrame(frame);
      const elapsed = now - lastDraw;
      if (elapsed < FRAME_MS - 1) return;
      lastDraw = now;

      if (now - lastSpawn > 2000) {
        if (Math.random() < 0.4) createShootingStar();
        lastSpawn = now;
      }
      // (a long gap — tab switch, hitch — is clamped so nothing jumps across the screen)
      draw(Math.min(elapsed, 100));
    }

    function start() {
      if (animationFrameId || reducedMotion || document.hidden) return;
      lastDraw = performance.now();
      lastSpawn = lastDraw;
      animationFrameId = requestAnimationFrame(frame);
    }

    function stop() {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = 0;
    }

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      // (setting the size resets the context transform)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      initStars();
      draw(0);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) stop();
      else start();
    };

    resize();
    start();

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("resize", resize);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("resize", resize);
      stop();
    };
  }, [isLightTheme, isHomePage]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        width: "100vw",
        height: "100vh",
        zIndex: 0,
        pointerEvents: "none",
      }}
    />
  );
}
