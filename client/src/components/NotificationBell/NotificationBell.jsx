import React, { useState, useEffect, useRef } from "react";
import axios from "axios";
import { createPortal } from "react-dom";
import "./NotificationBell.css";

import { API } from "../../config";

const NotificationBell = () => {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showDropdown, setShowDropdown] = useState(false);
  const bellContainerRef = useRef(null);
  const bellButtonRef = useRef(null);
  const dropdownWrapperRef = useRef(null);

  useEffect(() => {
    // Poll only while the tab is visible: dashboards are often left open all
    // day in background tabs, which otherwise keeps hitting the 1-core API.
    const pollIfVisible = () => {
      if (!document.hidden) fetchUnreadCount();
    };
    fetchUnreadCount();
    const interval = setInterval(pollIfVisible, 60000);
    document.addEventListener("visibilitychange", pollIfVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", pollIfVisible);
    };
  }, []);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      const clickedOutsideBell = bellContainerRef.current && !bellContainerRef.current.contains(e.target);
      const clickedOutsideDropdown = dropdownWrapperRef.current && !dropdownWrapperRef.current.contains(e.target);

      if (clickedOutsideBell && clickedOutsideDropdown) {
        setShowDropdown(false);
      }
    };
    // Escape closes the panel and puts focus back on the bell
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowDropdown(false);
        bellButtonRef.current?.focus();
      }
    };
    if (showDropdown) {
      document.addEventListener("mousedown", handleOutsideClick);
      document.addEventListener("keydown", handleKeyDown);
      fetchNotifications();
    }
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showDropdown]);

  const fetchUnreadCount = async () => {
    try {
      const res = await axios.get(`${API}/api/notifications/unread-count`, {
        withCredentials: true,
      });
      setUnreadCount(res.data.unread_count);
    } catch (err) {
      console.error("Error fetching unread count:", err);
    }
  };

  const fetchNotifications = async () => {
    try {
      const res = await axios.get(`${API}/api/notifications`, {
        withCredentials: true,
      });
      setNotifications(res.data);
    } catch (err) {
      console.error("Error fetching notifications:", err);
    }
  };

  const handleMarkAsRead = async (id, isRead) => {
    if (isRead) return;
    try {
      await axios.put(
        `${API}/api/notifications/${id}/read`,
        {},
        { withCredentials: true },
      );
      fetchUnreadCount();
      fetchNotifications();
    } catch (err) {
      console.error("Error marking notification as read:", err);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await axios.put(
        `${API}/api/notifications/read-all`,
        {},
        { withCredentials: true },
      );
      fetchUnreadCount();
      fetchNotifications();
    } catch (err) {
      console.error("Error marking all read:", err);
    }
  };

  const formatTime = (timestamp) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      month: "short",
      day: "numeric",
    });
  };

  const BellIcon = ({ className }) => (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
    </svg>
  );

  return (
    <div className="notification-bell-container" ref={bellContainerRef}>
      <button
        type="button"
        ref={bellButtonRef}
        className={`bell-icon ${showDropdown ? "active" : ""}`}
        onClick={() => setShowDropdown(!showDropdown)}
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
        aria-expanded={showDropdown}
        aria-controls="notifications-panel"
      >
        <BellIcon className={unreadCount > 0 ? "has-unread" : ""} />
        {unreadCount > 0 && (
          <span className="unread-badge" aria-hidden="true">
            {unreadCount}
          </span>
        )}
      </button>

      {showDropdown &&
        createPortal(
          <div
            ref={dropdownWrapperRef}
            id="notifications-panel"
            className="notifications-dropdown-wrapper"
            role="region"
            aria-label="Notifications"
          >
            <div className={`notifications-dropdown glass-panel show`}>
              <div className="dropdown-header">
                <div className="dropdown-title-wrap">
                  <BellIcon className="dropdown-header-icon" />
                  <h3>Notifications</h3>
                </div>
                {unreadCount > 0 && (
                  <button className="mark-all-btn" onClick={handleMarkAllRead}>
                    Mark all as read
                  </button>
                )}
              </div>
              <div className="notifications-list">
                {notifications.length === 0 ? (
                  <div className="empty-notifications">
                    No notifications found
                  </div>
                ) : (
                  notifications.slice(0, 20).map((note) => (
                    <div
                      key={note.id}
                      className={`notification-item ${!note.is_read ? "unread" : ""}`}
                      onClick={() => handleMarkAsRead(note.id, note.is_read)}
                    >
                      <span className="notification-message">{note.message}</span>
                      <span className="notification-time">
                        {formatTime(note.created_at)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

export default NotificationBell;
