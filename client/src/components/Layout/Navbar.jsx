import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../../features/auth/context/AuthContext";
import Icon from "../common/Icon";
import NotificationBell from "../NotificationBell/NotificationBell";
import UserProfile from "../../features/users/components/UserProfile";
import "./Navbar.css";

// Below this width the links move into the menu panel (keep in sync with Navbar.css).
const COLLAPSE_QUERY = "(max-width: 1080px)";

// "/admin" is also the prefix of the showcase manager, so it only claims the project pages.
const isLinkActive = (pathname, link) =>
  link.match ? link.match(pathname) : pathname === link.to || pathname.startsWith(`${link.to}/`);

const Navbar = () => {
  const { user, updateUserTheme, theme, hasRole, hasPermission } = useAuth();
  const [useImageLogo, setUseImageLogo] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const location = useLocation();

  const themeMode = user?.theme_mode || theme || "dark";

  const isHomePage =
    window.location.pathname === "/" && location.pathname !== undefined;

  useEffect(() => {
    setIsMounted(true);
    const interval = setInterval(() => {
      setUseImageLogo((prev) => !prev);
    }, 300000);
    return () => clearInterval(interval);
  }, []);

  const closeMenu = useCallback(() => setIsMobileMenuOpen(false), []);

  // Any navigation (link, back button, redirect) closes the menu.
  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [location.pathname]);

  // While the menu is open: Escape closes it, the page behind it does not scroll,
  // and widening the window past the breakpoint (e.g. rotating a tablet) closes it.
  useEffect(() => {
    if (!isMobileMenuOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setIsMobileMenuOpen(false);
    };
    const mq = window.matchMedia ? window.matchMedia(COLLAPSE_QUERY) : null;
    const onBreakpoint = (e) => {
      if (!e.matches) setIsMobileMenuOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.body.classList.add("nav-menu-open");
    mq?.addEventListener?.("change", onBreakpoint);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.classList.remove("nav-menu-open");
      mq?.removeEventListener?.("change", onBreakpoint);
    };
  }, [isMobileMenuOpen]);

  const links = [
    user && hasRole("client") && !hasRole(["admin", "manager", "director"]) && {
      to: "/dashboard",
      icon: "dashboard",
      label: "Dashboard",
    },
    user && hasRole(["crew", "department head"]) && {
      to: "/crew-dashboard",
      icon: "dashboard",
      label: "Dashboard",
    },
    user && (hasRole(["admin", "manager", "director"]) || !hasRole(["client", "crew", "department head"])) && {
      to: "/admin",
      icon: "dashboard",
      label: "Dashboard",
      match: (p) => p === "/admin" || p.startsWith("/admin/projects"),
    },
    user && hasPermission("budget.view") && !hasRole(["crew", "department head"]) && {
      to: hasRole("client") ? "/budget" : "/admin-budget",
      icon: "payments",
      label: "Budget",
      match: (p) => ["/budget", "/budgets", "/admin-budget"].includes(p),
    },
    user && (hasPermission("user.view") || hasRole("admin")) && {
      to: "/users",
      icon: "groups",
      label: "Users",
    },
    user && hasPermission("finance.view") && {
      to: "/finance",
      icon: "assessment",
      label: "Finance",
    },
    user && hasPermission("schedule.view") && {
      to: "/schedule",
      icon: "calendar_month",
      label: "Schedule",
    },
    user && hasPermission("showcase.manage") && {
      to: "/admin/showcase",
      icon: "movie",
      label: "Showcase",
    },
  ].filter(Boolean);

  const hasLinks = links.length > 0;
  const menuOpen = hasLinks && isMobileMenuOpen;

  return (
    <>
      <nav
        className={`navbar ${isHomePage ? "is-home" : ""} ${!isMounted ? "no-transition" : ""} ${menuOpen ? "menu-open" : ""}`}
        aria-label="Main"
      >
        <Link
          to="/"
          className={`logo ${useImageLogo ? "is-image-mode" : "is-text-mode"}`}
          aria-label="Vision Division home"
        >
          <div className="logo-text-wrapper" aria-hidden="true">
            <span className="logo-text">VISION DIVISION</span>
          </div>
          <div className="logo-img-wrapper" aria-hidden="true">
            <img src="/logo.avif" alt="" className="logo-img" />
          </div>
        </Link>

        {hasLinks && (
          <ul id="main-nav-links" className={`nav-links ${menuOpen ? "mobile-open" : ""}`}>
            {links.map((link) => {
              const active = isLinkActive(location.pathname, link);
              return (
                <li key={link.to}>
                  <Link
                    to={link.to}
                    className={active ? "is-active" : undefined}
                    aria-current={active ? "page" : undefined}
                    onClick={closeMenu}
                  >
                    <Icon name={link.icon} modifiers="md" aria-hidden="true" />
                    <span>{link.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        <div className="navbar-controls">
          <div className="nav-item-flex">
            {!isHomePage && (
              <button
                type="button"
                className="theme-toggle-nav-btn"
                onClick={() => updateUserTheme(themeMode === "dark" ? "light" : "dark")}
                title={`Switch to ${themeMode === "dark" ? "Day" : "Night"} Mode`}
                aria-label={`Switch to ${themeMode === "dark" ? "light" : "dark"} theme`}
              >
                <Icon name={themeMode === "dark" ? "light_mode" : "dark_mode"} modifiers="md" aria-hidden="true" />
              </button>
            )}

            {user ? (
              <>
                <NotificationBell />
                <UserProfile />
              </>
            ) : null}
          </div>

          {hasLinks && (
            <button
              type="button"
              className={`hamburger ${menuOpen ? "active" : ""}`}
              onClick={() => setIsMobileMenuOpen((open) => !open)}
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              aria-expanded={menuOpen}
              aria-controls="main-nav-links"
            >
              <span className="bar"></span>
              <span className="bar"></span>
              <span className="bar"></span>
            </button>
          )}
        </div>
      </nav>
      {/* tap outside the open menu to close it */}
      <div
        className={`nav-menu-backdrop ${menuOpen ? "is-visible" : ""}`}
        onClick={closeMenu}
        aria-hidden="true"
      />
    </>
  );
};

export default Navbar;
