import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../../features/auth/context/AuthContext";
import Icon from "../common/Icon";
import NotificationBell from "../NotificationBell/NotificationBell";
import UserProfile from "../../features/users/components/UserProfile";
import "./Navbar.css";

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

  const toggleMobileMenu = () => {
    setIsMobileMenuOpen(!isMobileMenuOpen);
  };

  return (
    <nav
      className={`navbar ${isHomePage ? "is-home" : ""} ${!isMounted ? "no-transition" : ""}`}
    >
      <Link
        to="/"
        className={`logo ${useImageLogo ? "is-image-mode" : "is-text-mode"}`}
      >
        <div className="logo-text-wrapper">
          <span className="logo-text">VISION DIVISION</span>
        </div>
        <div className="logo-img-wrapper">
          <img src="/logo.avif" alt="VISION DIVISION" className="logo-img" />
        </div>
      </Link>

      <ul className={`nav-links ${isMobileMenuOpen ? "mobile-open" : ""}`}>
        {user && hasRole("client") && !hasRole(["admin", "manager", "director"]) && (
          <li>
            <Link to="/dashboard" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="dashboard" modifiers="sm" />
              <span>Dashboard</span>
            </Link>
          </li>
        )}

        {user && hasRole(["crew", "department head"]) && (
          <li>
            <Link
              to="/crew-dashboard"
              onClick={() => setIsMobileMenuOpen(false)}
            >
              <Icon name="dashboard" modifiers="sm" />
              <span>Dashboard</span>
            </Link>
          </li>
        )}

        {user && (hasRole(["admin", "manager", "director"]) || !hasRole(["client", "crew", "department head"])) && (
          <li>
            <Link to="/admin" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="dashboard" modifiers="md" />
              <span>Dashboard</span>
            </Link>
          </li>
        )}

        {user && hasPermission("budget.view") && !hasRole(["crew", "department head"]) && (
          <li>
            <Link
              to={hasRole("client") ? "/budget" : "/admin-budget"}
              onClick={() => setIsMobileMenuOpen(false)}
            >
              <Icon name="payments" modifiers="md" />
              <span>Budget</span>
            </Link>
          </li>
        )}

        {user && (hasPermission("user.view") || hasRole("admin")) && (
          <li>
            <Link to="/users" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="groups" modifiers="md" />
              <span>Users</span>
            </Link>
          </li>
        )}

        {user && hasPermission("finance.view") && (
          <li>
            <Link to="/finance" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="assessment" modifiers="md" />
              <span>Finance</span>
            </Link>
          </li>
        )}

        {user && hasPermission("schedule.view") && (
          <li>
            <Link to="/schedule" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="calendar_month" modifiers="md" />
              <span>Schedule</span>
            </Link>
          </li>
        )}

        {user && hasPermission("showcase.manage") && (
          <li>
            <Link to="/admin/showcase" onClick={() => setIsMobileMenuOpen(false)}>
              <Icon name="movie" modifiers="md" />
              <span>Showcase</span>
            </Link>
          </li>
        )}
      </ul>

      <div className="navbar-controls">
        <div className="nav-item-flex">
          {!isHomePage && (
            <button
              className="theme-toggle-nav-btn"
              onClick={() => updateUserTheme(themeMode === "dark" ? "light" : "dark")}
              title={`Switch to ${themeMode === "dark" ? "Day" : "Night"} Mode`}
              aria-label="Toggle Theme"
            >
              <Icon name={themeMode === "dark" ? "light_mode" : "dark_mode"} modifiers="md" />
            </button>
          )}

          {user ? (
            <>
              <NotificationBell />
              <UserProfile />
            </>
          ) : null}
        </div>

        <button
          className={`hamburger ${isMobileMenuOpen ? "active" : ""}`}
          onClick={toggleMobileMenu}
          aria-label="Toggle Menu"
        >
          <span className="bar"></span>
          <span className="bar"></span>
          <span className="bar"></span>
        </button>
      </div>
    </nav>
  );
};

export default Navbar;

