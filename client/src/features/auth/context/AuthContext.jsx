import React, { createContext, useState, useEffect, useContext, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { setupInterceptors } from "../../../services/api";
import { authService } from "../../../services/authService";
import SessionTimeoutModal from "../../../components/common/SessionTimeoutModal";

const AuthContext = createContext();

const PERMISSION_ALIASES = {
  "add child node": "hierarchy.node.add",
  "hierarchy.node.add": "add child node",
  "edit node": "hierarchy.node.edit",
  "hierarchy.node.edit": "edit node",
  "delete node": "hierarchy.node.delete",
  "hierarchy.node.delete": "delete node",
  "node draggable": "hierarchy.node.drag",
  "hierarchy.node.drag": "node draggable",
  "hierarchy.delete": "hierarchy.node.delete",
  "user.delete": "employee.delete",
  "employee.delete": "user.delete",
  "map.view": "project.view",
  "map.route.create": "project.edit",
  "map.route.edit": "project.edit",
  "map.route.delete": "project.edit",
  "map.crew.assign": "project.edit",
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [isTransiting, setIsTransiting] = useState(false);
  const [theme, setTheme] = useState(localStorage.getItem("theme_mode") || "dark");
  const navigate = useNavigate();

  // (functions handed out through the context are kept stable, and the context value below is memoized, so an
  // unrelated re-render of the provider does not re-render every component that reads useAuth())
  const applyTheme = useCallback((themeMode) => {
    const activeTheme = themeMode || "dark";
    console.log("applyTheme called with themeMode:", themeMode, "applying:", activeTheme);
    setTheme(activeTheme);
    if (activeTheme === "light") {
      document.documentElement.setAttribute("data-theme", "light");
      document.body.classList.add("light-theme");
    } else {
      document.documentElement.setAttribute("data-theme", "dark");
      document.body.classList.remove("light-theme");
    }
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const data = await authService.checkAuth();
      if (data && data.logged_in) {
        if (data.user && data.user.role) {
            data.user.role = String(data.user.role).toLowerCase().trim();
        }
        console.log("checkAuth success, user:", data.user);
        setUser(data.user);
        applyTheme(data.user.theme_mode);
      } else {
        setUser(null);
        applyTheme(localStorage.getItem("theme_mode") || "dark");
      }
    } catch (err) {
      setUser(null);
      applyTheme(localStorage.getItem("theme_mode") || "dark");
    } finally {
      setLoading(false);
    }
  }, [applyTheme]);

  useEffect(() => {
    let initialised = false;

    const cleanupInterceptor = setupInterceptors(() => {
      if (initialised && !sessionExpired) {
        setSessionExpired(true);
        setUser(null);
      }
    });

    checkAuth().finally(() => {
      initialised = true;
    });

    return cleanupInterceptor;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(async (username, password) => {
    try {
      const loggedInUser = await authService.login(username, password);
      if (loggedInUser && loggedInUser.role) {
          loggedInUser.role = String(loggedInUser.role).toLowerCase().trim();
      }
      setUser(loggedInUser);

      const localTheme = localStorage.getItem("theme_mode");
      const serverTheme = loggedInUser.theme_mode || "dark";
      const themeToApply = localTheme || serverTheme;

      applyTheme(themeToApply);

      if (localTheme && localTheme !== serverTheme) {
        try {
          await authService.updateTheme(localTheme);
          setUser((prev) => (prev ? { ...prev, theme_mode: localTheme } : null));
        } catch (_) {}
      }

      return { success: true, user: loggedInUser };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Login failed",
      };
    }
  }, [applyTheme]);

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } catch (err) {
      console.error("Logout failed", err);
    } finally {
      navigate("/", { replace: true });
      setTimeout(() => {
        setUser(null);
      }, 0);
    }
  }, [navigate]);

  const startTransition = useCallback((to) => {
    setIsTransiting(true);

    const failSafeId = setTimeout(() => setIsTransiting(false), 1500);

    setTimeout(() => {
      navigate(to);
      setTimeout(() => {
        setIsTransiting(false);
        clearTimeout(failSafeId);
      }, 500);
    }, 400);
  }, [navigate]);

  const isLoggedIn = !!user;
  const updateUserTheme = useCallback(async (newTheme) => {
    try {
      applyTheme(newTheme);
      localStorage.setItem("theme_mode", newTheme);
      if (isLoggedIn) {
        setUser((prev) => (prev ? { ...prev, theme_mode: newTheme } : null));
        await authService.updateTheme(newTheme);
      }
    } catch (err) {
      console.error("Failed to update theme", err);
    }
  }, [applyTheme, isLoggedIn]);


  useEffect(() => {
    if (!user) return;

    let timeoutId;
    let lastReset = 0;
    const IDLE_TIMEOUT = 30 * 60 * 1000;

    // mousemove / scroll fire many times a second: re-arm the 30-minute idle timer at most once a second
    const handleActivity = () => {
      const now = Date.now();
      if (now - lastReset < 1000) return;
      lastReset = now;
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        logout();
        setSessionExpired(true);
      }, IDLE_TIMEOUT);
    };

    const events = [
      "mousedown",
      "mousemove",
      "keypress",
      "scroll",
      "touchstart",
      "click",
    ];
    const opts = { passive: true };
    events.forEach((event) => window.addEventListener(event, handleActivity, opts));

    handleActivity();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      events.forEach((event) =>
        window.removeEventListener(event, handleActivity, opts),
      );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const normalizeRole = (r) => {
    if (!r) return "";
    return String(r).trim().toLowerCase().replace(/_/g, " ");
  };

  const hasRole = useCallback(
    (requiredRoles) => {
      if (!user) return false;
      const required = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles];
      const normalizedRequired = required.map(normalizeRole);

      const userRoles = [
        ...(user.roles || []),
        user.role,
      ]
        .filter(Boolean)
        .map(normalizeRole);

      return normalizedRequired.some((r) =>
        userRoles.some(
          (ur) =>
            ur === r ||
            (r === "client" && ur.startsWith("client")) ||
            (r === "crew" && (ur === "crew" || ur === "department head"))
        )
      );
    },
    [user]
  );

  const hasPermission = useCallback(
    (requiredPermissions) => {
      if (!user) return false;
      const required = Array.isArray(requiredPermissions)
        ? requiredPermissions
        : [requiredPermissions];
      const userPermissions = (user.permissions || []).map((p) =>
        String(p).trim().toLowerCase()
      );
      if (hasRole("admin")) return true;
      return required.some((p) => {
        const norm = String(p).trim().toLowerCase();
        if (userPermissions.includes(norm)) return true;
        if (norm === "hierarchy.node.delete" && userPermissions.includes("hierarchy.delete")) return true;
        const alias = PERMISSION_ALIASES[norm];
        return Boolean(alias && userPermissions.includes(alias.toLowerCase()));
      });
    },
    [user, hasRole]
  );

  const value = useMemo(
    () => ({
      user,
      loading,
      login,
      logout,
      checkAuth,
      hasRole,
      hasPermission,
      sessionExpired,
      isTransiting,
      startTransition,
      applyTheme,
      updateUserTheme,
      theme,
    }),
    [user, loading, login, logout, checkAuth, hasRole, hasPermission, sessionExpired, isTransiting,
      startTransition, applyTheme, updateUserTheme, theme],
  );

  return (
    <AuthContext.Provider value={value}>

      {children}
      {sessionExpired && (
        <SessionTimeoutModal
          onLogin={() => {
            setSessionExpired(false);
            startTransition("/login");
          }}
        />
      )}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
