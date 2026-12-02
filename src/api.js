const TOKEN_KEY = "mitaoe_venuebook_token";

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

async function request(endpoint, options = {}) {
  const token = getStoredToken();
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(endpoint, {
    ...options,
    headers
  });

  const contentType = response.headers.get("content-type") || "";
  let data;
  if (contentType.includes("application/json")) {
    data = await response.json();
  } else {
    data = { error: await response.text() };
  }

  if (response.status === 401) {
    setStoredToken(null);
  }

  if (!response.ok) {
    const error = new Error(data.error || data.message || "Request failed");
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

export const api = {
  // Auth
  async loginStudent(prn, password = "") {
    const data = await request("/api/auth/student-login", {
      method: "POST",
      body: JSON.stringify({ prn: prn?.trim(), password })
    });
    setStoredToken(data.token);
    return data;
  },

  async loginTeacher(email, password) {
    const data = await request("/api/auth/teacher-login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
    setStoredToken(data.token);
    return data;
  },

  async loginAdmin(email, password) {
    const data = await request("/api/auth/admin-login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
    setStoredToken(data.token);
    return data;
  },

  async getMe() {
    return request("/api/auth/me");
  },

  logout() {
    setStoredToken(null);
  },

  async recoverPassword(identifier) {
    return request("/api/auth/recover-password", {
      method: "POST",
      body: JSON.stringify({ identifier })
    });
  },

  async changePassword(currentPassword, newPassword) {
    return request("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword })
    });
  },

  // Venues
  async getVenues(includeInactive = false) {
    const query = includeInactive ? "?includeInactive=true" : "";
    return request(`/api/venues${query}`);
  },

  async createVenue(venueData) {
    return request("/api/venues", {
      method: "POST",
      body: JSON.stringify(venueData)
    });
  },

  async updateVenue(id, venueData) {
    return request(`/api/venues/${id}`, {
      method: "PUT",
      body: JSON.stringify(venueData)
    });
  },

  // Students (TY Div-A Roll Call Roster)
  async getStudents() {
    return request("/api/students");
  },

  // Photo Upload
  async uploadPhoto(dataUrl) {
    return request("/api/upload", {
      method: "POST",
      body: JSON.stringify({ dataUrl })
    });
  },

  // Excel Report Download
  async downloadExcel(params = {}) {
    const token = getStoredToken();
    const searchParams = new URLSearchParams();
    if (params.status && params.status !== "all") searchParams.set("status", params.status);
    if (params.venue_id && params.venue_id !== "all") searchParams.set("venue_id", params.venue_id);
    if (params.batch && params.batch !== "all") searchParams.set("batch", params.batch);
    if (params.date_group && params.date_group !== "all") searchParams.set("date_group", params.date_group);
    if (params.date_from) searchParams.set("date_from", params.date_from);
    if (params.date_to) searchParams.set("date_to", params.date_to);

    const qs = searchParams.toString();
    const url = `/api/export/excel${qs ? `?${qs}` : ""}`;

    const res = await fetch(url, {
      headers: {
        Authorization: token ? `Bearer ${token}` : ""
      }
    });
    if (!res.ok) throw new Error("Excel export failed");

    const blob = await res.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `MITAOE_Room_Booking_Report_${new Date().toISOString().split("T")[0]}.xlsx`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try {
        document.body.removeChild(a);
        window.URL.revokeObjectURL(blobUrl);
      } catch {}
    }, 1500);
  },

  // Bookings
  async getBookings(params = {}) {
    const searchParams = new URLSearchParams();
    if (params.status && params.status !== "all") searchParams.set("status", params.status);
    if (params.venue_id && params.venue_id !== "all") searchParams.set("venue_id", params.venue_id);
    if (params.batch && params.batch !== "all") searchParams.set("batch", params.batch);
    if (params.date_group && params.date_group !== "all") searchParams.set("date_group", params.date_group);
    if (params.sort_by) searchParams.set("sort_by", params.sort_by);
    if (params.date_from) searchParams.set("date_from", params.date_from);
    if (params.date_to) searchParams.set("date_to", params.date_to);
    if (params.search) searchParams.set("search", params.search);

    const qs = searchParams.toString();
    return request(`/api/bookings${qs ? `?${qs}` : ""}`);
  },

  async createBooking(bookingData) {
    return request("/api/bookings", {
      method: "POST",
      body: JSON.stringify(bookingData)
    });
  },

  async recommendVenues(recommendationInput) {
    return request("/api/ml/recommend-venues", {
      method: "POST",
      body: JSON.stringify(recommendationInput)
    });
  },

  async getApprovalProbability(bookingInput) {
    return request("/api/ml/approval-probability", {
      method: "POST",
      body: JSON.stringify(bookingInput)
    });
  },

  async updateBookingStatus(bookingId, status, reason = "", adminRemark = "") {
    return request(`/api/bookings/${bookingId}/status`, {
      method: "PUT",
      body: JSON.stringify({ status, reason, remark: adminRemark, admin_remark: adminRemark })
    });
  },

  async cancelBooking(bookingId) {
    return request(`/api/bookings/${bookingId}/cancel`, {
      method: "PUT"
    });
  },

  // Booking Documents
  async getBookingDocument(bookingId) {
    return request(`/api/bookings/${bookingId}/document`);
  },

  async retryBookingDocument(bookingId) {
    return request(`/api/bookings/${bookingId}/document/retry`, {
      method: "POST"
    });
  },

  async downloadBookingDocument(bookingId, { preview = false } = {}) {
    const token = getStoredToken();
    const endpoint = `/api/bookings/${bookingId}/document/download?token=${encodeURIComponent(token || "")}${preview ? "&preview=true" : ""}`;

    if (preview) {
      window.open(endpoint, "_blank");
      return;
    }

    // Trigger direct, reliable download via browser
    const a = document.createElement("a");
    a.style.display = "none";
    a.href = endpoint;
    a.setAttribute("download", `VenueBook_Approval_${bookingId}.pdf`);
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try { document.body.removeChild(a); } catch {}
    }, 1500);
  },

  getDocumentDownloadUrl(bookingId, { preview = false } = {}) {
    const token = getStoredToken();
    return `/api/bookings/${bookingId}/document/download?token=${encodeURIComponent(token || "")}${preview ? "&preview=true" : ""}`;
  },

  // Admin Dashboard & Operations
  async getAdminStats() {
    return request("/api/admin/stats");
  },

  async getAdminInsights() {
    return request("/api/admin/ml-insights");
  },

  async getAuditLogs(limit = 50) {
    return request(`/api/admin/audit-logs?limit=${limit}`);
  },

  async getUsers(params = {}) {
    const searchParams = new URLSearchParams();
    if (params.role) searchParams.set("role", params.role);
    if (params.search) searchParams.set("search", params.search);
    const qs = searchParams.toString();
    return request(`/api/admin/users${qs ? `?${qs}` : ""}`);
  },

  async provisionUser(userData) {
    return request("/api/admin/users", {
      method: "POST",
      body: JSON.stringify(userData)
    });
  },

  // Notifications
  async getNotifications() {
    return request("/api/notifications");
  },

  async markNotificationsRead() {
    return request("/api/notifications/mark-read", {
      method: "POST"
    });
  },

  async getSystemStatus() {
    return request("/api/system/status");
  }
};
