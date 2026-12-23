import api, { handleApiError } from "./api";
import { API } from "../config";

// Uploaded showcase images are stored as API-relative paths (/api/showcase/media/<id>?v=…) so the same
// database works locally (CRA proxy) and in production (API on its own subdomain).
export const mediaUrl = (u) => {
  if (!u) return "";
  return u.startsWith("/api/") ? `${API}${u}` : u;
};

const call = async (fn) => {
  try {
    return (await fn()).data;
  } catch (error) {
    return handleApiError(error);
  }
};

export const showcaseService = {
  // published films (admins can ask for drafts too)
  list: (includeDrafts = false) => call(() => api.get("/api/showcase", { params: includeDrafts ? { all: 1 } : {} })),
  get: (slug) => call(() => api.get(`/api/showcase/${encodeURIComponent(slug)}`)),
  create: (data) => call(() => api.post("/api/showcase", data)),
  update: (id, data) => call(() => api.put(`/api/showcase/${id}`, data)),
  remove: (id) => call(() => api.delete(`/api/showcase/${id}`)),
  // image: a data:image/… URL; returns { url }
  uploadImage: (image) => call(() => api.post("/api/showcase/media", { image })),
};

export default showcaseService;
