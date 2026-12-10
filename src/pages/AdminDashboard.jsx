// src/pages/AdminDashboard.jsx
import React, { useState, useEffect } from "react";
import {
  getAllBookings, approveBooking, rejectBooking, addBookingPayment, updateManualBooking,
  updateRequestedBooking, deleteManualBooking,
  checkInBooking, checkOutBooking, markNoShow, createBooking
} from "../firebase/bookingService";
import { getBlockedDates, addBlockedDate, removeBlockedDate } from "../firebase/availabilityService";
import { sendApprovalEmail, sendRejectionEmail } from "../firebase/emailService";
import { doc, setDoc, getDocs, collection, deleteDoc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../firebase/config";
import { generateBookingPDF } from "../firebase/pdfService";

const SAFFRON = "#C4581A";
const GOLD    = "#D4A017";
const DEEP    = "#1a0a00";
const GREEN   = "#2e7d52";
const RED     = "#c0392b";

function sanitizeIdNumber(val) {
  return (val || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

function formatGuestGender(gender) {
  if (gender === "female" || gender === "Female" || gender === "女性") return "Female";
  if (gender === "male" || gender === "Male" || gender === "男性") return "Male";
  return gender || "—";
}

function formatSubmissionTime(booking) {
  return booking.createdAt?.toDate?.().toLocaleString() || booking.submittedAt || "—";
}

function formatPaymentMethod(method) {
  if (method === "bank_transfer") return "Bank transfer";
  if (method === "cash") return "Cash";
  if (method === "other") return "Other";
  return method || "—";
}

function getPaymentTotal(payments) {
  return (Array.isArray(payments) ? payments : []).reduce(
    (total, payment) => total + (Number(payment.amount) || 0),
    0
  );
}

function localDateString() {
  const date = new Date();
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
}

function getManualBookingDetails(form) {
  const checkinDate = new Date(`${form.checkin}T00:00:00Z`);
  const checkoutDate = new Date(`${form.checkout}T00:00:00Z`);
  const guests = Number(form.guests);

  if (!form.name.trim() || !form.email.trim() || !form.checkin || !form.checkout) {
    throw new Error("Please fill in the guest name, email, check-in, and check-out dates.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    throw new Error("Enter a valid guest email address.");
  }
  if (
    Number.isNaN(checkinDate.getTime()) ||
    Number.isNaN(checkoutDate.getTime()) ||
    checkinDate.toISOString().slice(0, 10) !== form.checkin ||
    checkoutDate.toISOString().slice(0, 10) !== form.checkout ||
    checkoutDate <= checkinDate
  ) {
    throw new Error("Check-out date must be after the check-in date.");
  }
  if (!Number.isInteger(guests) || guests < 1 || guests > 4) {
    throw new Error("Guest count must be between 1 and 4.");
  }
  const selectedRoomCount = Number(form.room1_checked) + Number(form.room2_checked);
  if (selectedRoomCount === 0) {
    throw new Error("Select at least one room for this booking.");
  }
  if (guests > selectedRoomCount * 2) {
    throw new Error("The selected rooms do not have enough capacity for the guest count.");
  }
  if (!["seva", "darshan", "retreat"].includes(form.purpose)) {
    throw new Error("Choose a valid booking purpose.");
  }

  const nights = Math.round((checkoutDate - checkinDate) / 86400000);
  const notes = form.notes.trim();
  return {
    stay: {
      checkin: form.checkin,
      checkin_time: form.checkin_time,
      checkout: form.checkout,
      checkout_time: form.checkout_time,
      guestsCount: String(guests),
      room1_checked: form.room1_checked,
      room2_checked: form.room2_checked,
    },
    guest: {
      full_name: form.name.trim(),
      email: form.email.trim().toLowerCase(),
      phone: form.phone.trim(),
      id_number: sanitizeIdNumber(form.id_number) || "—",
    },
    purpose: {
      type: form.purpose,
      recommender_name: notes,
      special: notes,
    },
    nights,
    total: nights * (form.purpose === "seva" ? 2000 : 7000) * guests,
  };
}

const STATUS_COLORS = {
  pending:    { bg: "#fff8e6", border: "#f0c040", text: "#8a6010", label: "Pending" },
  waiting:    { bg: "#f3e5f5", border: "#ab47bc", text: "#6a1b9a", label: "Waiting List" },
  approved:   { bg: "#eafaf1", border: "#60c080", text: "#2e7d52", label: "Approved" },
  rejected:   { bg: "#fdf0f0", border: "#e08080", text: "#c0392b", label: "Rejected" },
  cancelled:  { bg: "#f5f5f5", border: "#b0bec5", text: "#37474f", label: "Cancelled" },
  checkedin:  { bg: "#e8f4ff", border: "#6090e0", text: "#1a4a8a", label: "Checked In" },
  checkedout: { bg: "#f4f4f4", border: "#c0c0c0", text: "#606060", label: "Checked Out" },
  noshow:     { bg: "#f5f5f5", border: "#b0bec5", text: "#37474f", label: "No Show" },
};

function StatusBadge({ status }) {
  var s = STATUS_COLORS[status] || STATUS_COLORS.pending;
  return (
    <span style={{
      background: s.bg,
      border: "1px solid " + s.border,
      color: s.text,
      borderRadius: 12,
      padding: "4px 10px",
      fontSize: 12,
      fontWeight: 500,
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      lineHeight: 1,
      height: "fit-content"
    }}>
      {s.label}
    </span>
  );
}

function SectionHead({ children }) {
  return (
    <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 10, color: "#7a5c3a", paddingBottom: 6, borderBottom: "1px solid #f0e8d8" }}>
      {children}
    </div>
  );
}

function DetailRow({ label, value }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", fontSize: 14, borderBottom: "0.5px solid #f0e8d8" }}>
      <span style={{ color: "#7a5c3a", flexShrink: 0, paddingRight: 12 }}>{label}</span>
      <span style={{ fontWeight: 500, textAlign: "right" }}>{value || "—"}</span>
    </div>
  );
}

function BookingRow({ booking: b, onClick }) {
  let roomString = "";
  if (b.stay) {
    if (b.stay.room1_checked) roomString += "Mataji Ashram (201) ";
    if (b.stay.room2_checked) roomString += "Prabhuji Ashram (202)";
    if (!roomString.trim()) roomString = b.stay.roomsCount ? `${b.stay.roomsCount} room(s)` : "—";
  }

  const hasSpecialNotes = Boolean(b.purpose?.special || b.purpose?.medical);

  return (
    <div onClick={onClick} style={{ background: "#fff", border: "1px solid #e8ddd0", borderRadius: 10, padding: "14px 18px", marginBottom: 10, cursor: "pointer", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 160 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600, fontSize: 16 }}>{b.guest && b.guest.full_name}</span>
          {hasSpecialNotes && (
            <span style={{
              background: "#fef3c7",
              color: "#92400e",
              border: "1px solid #fcd34d",
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 6,
              fontWeight: 600
            }}>
              📝 Special Note
            </span>
          )}
        </div>
        <div style={{ fontSize: 12, color: "#9a7a4a", marginTop: 2 }}>
          {b.id} · {b.stay && b.stay.checkin} → {b.stay && b.stay.checkout}
        </div>
      </div>
      <div style={{ fontSize: 13, color: "#7a5c3a" }}>
        {b.stay && b.stay.guestsCount} guest(s) · {roomString}
      </div>
      <div style={{ fontSize: 14, fontWeight: 500, color: SAFFRON }}>
        ¥{(b.total || 0).toLocaleString()}
      </div>
      <StatusBadge status={b.status} />
      <div style={{ color: "#9a7a4a", fontSize: 18 }}>›</div>
    </div>
  );
}

function OccupancyCalendar({ bookings, blockedDates }) {
  var today = new Date();
  var days = Array.from({ length: 60 }, function(_, i) {
    var d = new Date(today);
    d.setDate(today.getDate() + i);
    return d.toISOString().split("T")[0];
  });

  function getRoomOccupancy(date, roomId) {
    if (blockedDates.includes(date)) return { status: "blocked", occupants: 0 };

    var occupants = bookings.reduce(function(total, booking) {
      if (
        !booking.stay ||
        booking.stay.checkin > date ||
        booking.stay.checkout <= date ||
        !["approved", "checkedin"].includes(booking.status) ||
        booking.stay[roomId + "_checked"] !== true
      ) {
        return total;
      }

      var guestCount = parseInt(booking.stay.guestsCount, 10) || 1;
      var selectedRooms = ["room1", "room2"].filter(function(id) {
        return booking.stay[id + "_checked"] === true;
      });
      var party = [booking.guest, ...(Array.isArray(booking.coGuests) ? booking.coGuests : [])];
      var hasCompleteGenderDetails = party.length === guestCount &&
        party.every(function(person) {
          return person.gender === "female" || person.gender === "male";
        });

      if (hasCompleteGenderDetails) {
        var roomGender = roomId === "room1" ? "female" : "male";
        return total + party.filter(function(person) {
          return person.gender === roomGender;
        }).length;
      }

      if (selectedRooms.length === 1) return total + guestCount;

      var roomIndex = selectedRooms.indexOf(roomId);
      var baseOccupants = Math.floor(guestCount / selectedRooms.length);
      var extraOccupants = guestCount % selectedRooms.length;
      return total + baseOccupants + (roomIndex < extraOccupants ? 1 : 0);
    }, 0);

    var cappedOccupants = Math.min(occupants, 2);
    return {
      status: cappedOccupants > 0 ? "occupied" : "free",
      occupants: cappedOccupants,
    };
  }

  var colors = { free: "#d1d5db", occupied: "#ef4444", blocked: "#57534e" };
  var labels = { free: "Free", occupied: "Occupied", blocked: "Blocked" };
  var rooms = [
    { id: "room1", label: "R1 — Mataji Ashram (201)" },
    { id: "room2", label: "R2 — Prabhuji Ashram (202)" },
  ];
  var todayStr = today.toISOString().split("T")[0];

  return (
    <div>
      <div style={{ display: "flex", gap: 14, marginBottom: 16, fontSize: 13 }}>
        {["free", "occupied", "blocked"].map(function(k) {
          return (
            <div key={k} style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ width: 16, height: 16, borderRadius: 4, background: colors[k], border: "1px solid #c8c0b5" }} />
              <span style={{ color: "#7a5c3a" }}>{labels[k]}</span>
            </div>
          );
        })}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
          <thead>
            <tr>
              <th style={{ padding: "6px 10px", color: "#7a5c3a", textAlign: "left", fontWeight: 500 }}>Date</th>
              {rooms.map(function(room) {
                return (
                  <th key={room.id} style={{ padding: "6px 10px", color: "#7a5c3a", textAlign: "center", fontWeight: 500 }}>
                    {room.label}<br /><span style={{ fontSize: 10, fontWeight: 400 }}>2 beds</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {days.map(function(date) {
              var isToday = date === todayStr;
              return (
                <tr key={date} style={{ background: isToday ? "#fff8f0" : "transparent" }}>
                  <td style={{ padding: "5px 10px", borderBottom: "0.5px solid #f0e8d8", fontWeight: isToday ? 600 : 400, color: isToday ? SAFFRON : DEEP }}>
                    {date}{isToday ? " ← today" : ""}
                  </td>
                  {rooms.map(function(room) {
                    var occupancy = getRoomOccupancy(date, room.id);
                    var occupiedBeds = occupancy.status === "blocked" ? 2 : occupancy.occupants;
                    var occupancyLabel = occupancy.status === "blocked"
                      ? "Blocked"
                      : `${occupancy.occupants} of 2 beds occupied, ${2 - occupancy.occupants} free`;
                    return (
                      <td key={room.id} style={{ padding: "5px 10px", borderBottom: "0.5px solid #f0e8d8", textAlign: "center" }}>
                        <span
                          role="img"
                          aria-label={`${date}, ${room.label}, ${occupancyLabel}`}
                          title={`${date} · ${room.label} · ${occupancyLabel}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 4,
                          }}
                        >
                          {[0, 1].map(function(bedIndex) {
                            var isOccupied = occupancy.status === "blocked" || bedIndex < occupiedBeds;
                            return (
                              <span
                                key={bedIndex}
                                style={{
                                  display: "inline-block",
                                  width: 12,
                                  height: 12,
                                  boxSizing: "border-box",
                                  background: isOccupied ? colors[occupancy.status === "blocked" ? "blocked" : "occupied"] : colors.free,
                                  border: "1px solid #b8b0a5",
                                  borderRadius: 3,
                                  boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                                }}
                              />
                            );
                          })}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function AdminDashboard({ role, onLogout }) {
  const [bookings, setBookings]         = useState([]);
  const [blacklist, setBlacklist]       = useState([]);
  const [loading, setLoading]           = useState(true);
  const [view, setView]                 = useState("dashboard");
  const [selectedId, setSelectedId]     = useState(null);
  const [manualEditId, setManualEditId] = useState(null);
  const [filter, setFilter]             = useState("all");
  const [rejectModal, setRejectModal]   = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [infoModal, setInfoModal]       = useState(false);
  const [infoMsg, setInfoMsg]           = useState("");
  const [blockedDates, setBlockedDates] = useState([]);
  const [blockDate, setBlockDate]       = useState("");
  const [blEmail, setBlEmail]           = useState("");
  const [blIdNum, setBlIdNum]           = useState("");
  const [paymentAmount, setPaymentAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [paymentDate, setPaymentDate]     = useState(localDateString);
  const [paymentNote, setPaymentNote]     = useState("");
  
  const [manualForm, setManualForm]     = useState({ name: "", email: "", phone: "", id_number: "", checkin: "", checkin_time: "15:00", checkout: "", checkout_time: "11:00", guests: "1", room1_checked: false, room2_checked: false, purpose: "seva", notes: "" });
  const [requestEditId, setRequestEditId] = useState(null);
  const [toast, setToast]               = useState({ msg: "", type: "success" });
  const [sendingConfirmationId, setSendingConfirmationId] = useState(null);

  const ROOMS_CATALOG = [
    { id: "room1", name: "Mataji Ashram (201)" },
    { id: "room2", name: "Prabhuji Ashram (202)" },
  ];

  var isSuperAdmin = role === "superadmin";
  var selected = bookings.find(function(b) { return b.id === selectedId; });
  var requestBeingEdited = requestEditId
    ? bookings.find(function(b) { return b.id === requestEditId; })
    : null;

  async function loadData() {
    setLoading(true);
    try {
      var data = await getAllBookings();
      data = data.filter(b => b.id !== "ISK-AN8HJ1");
      data.sort((x, y) => {
        const xCreatedAt = x.createdAt?.toMillis?.() ?? Date.parse(x.submittedAt || "");
        const yCreatedAt = y.createdAt?.toMillis?.() ?? Date.parse(y.submittedAt || "");
        return (Number.isNaN(xCreatedAt) ? 0 : xCreatedAt) - (Number.isNaN(yCreatedAt) ? 0 : yCreatedAt);
      });
      setBookings(data);
      
      const bSnap = await getDocs(collection(db, "blacklist"));
      setBlacklist(bSnap.docs.map(d => d.data()));

      const blocked = await getBlockedDates();
      setBlockedDates(blocked);
    } catch(err) { showToast(err.message, "error"); }
    setLoading(false);
  }

  useEffect(function() {
    var active = true;
    var unsubscribeBookings;

    loadData().then(function() {
      if (!active) return;

      unsubscribeBookings = onSnapshot(
        collection(db, "bookings"),
        function(snapshot) {
          var data = snapshot.docs
            .map(function(bookingDoc) {
              return Object.assign({ id: bookingDoc.id }, bookingDoc.data());
            })
            .filter(function(booking) {
              return booking.id !== "ISK-AN8HJ1";
            });
          data.sort(function(x, y) {
            const xCreatedAt = x.createdAt?.toMillis?.() ?? Date.parse(x.submittedAt || "");
            const yCreatedAt = y.createdAt?.toMillis?.() ?? Date.parse(y.submittedAt || "");
            return (Number.isNaN(xCreatedAt) ? 0 : xCreatedAt) - (Number.isNaN(yCreatedAt) ? 0 : yCreatedAt);
          });
          setBookings(data);
        },
        function(error) {
          console.error("Live booking sync failed:", error);
          showToast(`Live booking sync failed: ${error.message}`, "error");
        }
      );
    });

    return function() {
      active = false;
      if (unsubscribeBookings) unsubscribeBookings();
    };
  }, []);
  useEffect(function() {
    setPaymentAmount("");
    setPaymentMethod("cash");
    setPaymentDate(localDateString());
    setPaymentNote("");
  }, [selectedId]);

  function showToast(msg, type) {
    setToast({ msg: msg, type: type || "success" });
    setTimeout(function() { setToast({ msg: "", type: "success" }); }, 4000);
  }

  function isUserBlacklisted(b) {
    if (!b || !b.guest) return false;
    const email = (b.guest.email || "").trim().toLowerCase();
    const idNum = (b.guest.id_number || "").trim().toLowerCase();
    return blacklist.some(x => {
      const bEmail = (x.email || "").trim().toLowerCase();
      const bId = (x.id_number || "").trim().toLowerCase();
      return (bEmail && bEmail === email) || (bId && bId === idNum);
    });
  }

  async function handleCommitBlock() {
    if (!blockDate) return;
    if (blockedDates.includes(blockDate)) return;
    try {
      await addBlockedDate(blockDate);
      setBlockedDates(prev => [...prev, blockDate]);
      showToast(`${blockDate} locked down.`);
      setBlockDate("");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleRemoveBlock(d) {
    try {
      await removeBlockedDate(d);
      setBlockedDates(prev => prev.filter(x => x !== d));
      showToast(`${d} unblocked.`);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleApprove(id) {
    const targetBooking = bookings.find(b => b.id === id);
    try {
      await approveBooking(id, isSuperAdmin ? "Super Admin" : "Coordinator");
      setBookings(prevBookings => 
        prevBookings.map(item => item.id === id ? { ...item, status: "approved" } : item)
      );
      showToast("Stay approved! Status updated to Approved.");
      if (targetBooking) {
        sendApprovalEmail(targetBooking).catch(err => console.error("Email dispatch failed:", err));
      }
    } catch(err) { showToast(err.message, "error"); }
  }

  async function handleResendConfirmation(booking) {
    const recipient = booking.guest?.email?.trim();
    if (!recipient) {
      showToast("This booking has no guest email address.", "error");
      return;
    }

    setSendingConfirmationId(booking.id);
    try {
      await sendApprovalEmail(booking);
      showToast(`Confirmation email sent to ${recipient}.`);
    } catch (error) {
      console.error("Manual booking confirmation email failed:", error);
      showToast(`Could not send confirmation email: ${error.message}`, "error");
    } finally {
      setSendingConfirmationId(null);
    }
  }

  async function handleReject(id) {
    const targetBooking = bookings.find(b => b.id === id);
    const reason = rejectReason || "Requested dates or rooms are currently unavailable.";
    try {
      await rejectBooking(id, reason);
      setBookings(prevBookings => 
        prevBookings.map(item => item.id === id ? { ...item, status: "rejected" } : item)
      );
      setRejectModal(false); 
      setRejectReason(""); 
      showToast("Booking rejected.");
      if (targetBooking) {
        sendRejectionEmail(targetBooking, reason).catch(err => console.error("Email rejection dispatch failed:", err));
      }
    } catch(err) { showToast(err.message, "error"); }
  }

  async function handleCheckin(id) {
    try { 
      await checkInBooking(id); 
      setBookings(prevBookings => 
        prevBookings.map(item => item.id === id ? { ...item, status: "checkedin" } : item)
      );
      showToast("Guest checked in."); 
    } catch(err) { showToast(err.message, "error"); }
  }

  async function handleCheckout(id) {
    try { 
      await checkOutBooking(id); 
      setBookings(prevBookings => 
        prevBookings.map(item => item.id === id ? { ...item, status: "checkedout" } : item)
      );
      showToast("Guest checked out."); 
    } catch(err) { showToast(err.message, "error"); }
  }

  async function handleRecordPayment(event) {
    event.preventDefault();
    const amount = Number(paymentAmount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      showToast("Enter a positive whole-number amount in yen.", "error");
      return;
    }

    try {
      const payments = await addBookingPayment(selectedId, {
        amount,
        method: paymentMethod,
        paidAt: paymentDate,
        note: paymentNote,
        recordedBy: auth.currentUser?.email || (isSuperAdmin ? "Super Admin" : "Coordinator"),
      });
      setBookings(prevBookings =>
        prevBookings.map(item => item.id === selectedId ? { ...item, payments } : item)
      );
      setPaymentAmount("");
      setPaymentMethod("cash");
      setPaymentDate(localDateString());
      setPaymentNote("");
      showToast("Payment recorded.");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function handleNoShow(id) {
    try { 
      await markNoShow(id); 
      setBookings(prevBookings => 
        prevBookings.map(item => item.id === id ? { ...item, status: "noshow" } : item)
      );
      showToast("Marked as No Show."); 
    } catch(err) { showToast(err.message, "error"); }
  }

  async function addPersonToBlacklist() {
    if (!blEmail.trim() && !blIdNum.trim()) return;
    try {
      const docKey = blEmail.trim().toLowerCase() || blIdNum.trim().toLowerCase();
      await setDoc(doc(db, "blacklist", docKey), { 
        email: blEmail.trim().toLowerCase(), 
        id_number: sanitizeIdNumber(blIdNum) 
      });
      setBlEmail(""); setBlIdNum(""); 
      await loadData();
      showToast("Committed profile to security blacklist.");
    } catch(e) { showToast(e.message, "error"); }
  }

  async function handleManualBooking() {
    try {
      const details = getManualBookingDetails(manualForm);
      if (manualEditId) {
        const updatedBooking = await updateManualBooking(
          manualEditId,
          details,
          auth.currentUser?.email || (isSuperAdmin ? "Super Admin" : "Coordinator")
        );
        setBookings(previous =>
          previous.map(booking => booking.id === manualEditId ? { ...booking, ...updatedBooking } : booking)
        );
        setSelectedId(manualEditId);
        setManualEditId(null);
        setRequestEditId(null);
        setView("detail");
        showToast("Manual booking updated.");
      } else if (requestEditId) {
        const updatedBooking = await updateRequestedBooking(
          requestEditId,
          details,
          auth.currentUser?.email || (isSuperAdmin ? "Super Admin" : "Coordinator")
        );
        setBookings(previous =>
          previous.map(booking => booking.id === requestEditId ? { ...booking, ...updatedBooking } : booking)
        );
        setSelectedId(requestEditId);
        setRequestEditId(null);
        setView("detail");
        if (updatedBooking.status === "approved") {
          try {
            await sendApprovalEmail(updatedBooking);
            showToast(`Booking updated. Confirmation email sent to ${updatedBooking.guest?.email}.`);
          } catch (emailError) {
            console.error("Updated booking confirmation email failed:", emailError);
            showToast(`Booking updated, but the confirmation email could not be sent: ${emailError.message}`, "error");
          }
        } else {
          showToast("Booking request updated.");
        }
      } else {
        const manualBooking = {
          ...details,
          guest: {
            ...details.guest,
            id_filename: "Manual Backoffice Log Entry",
            country: "—",
            city: "—",
            address: "—",
            age: "—",
            gender: "—",
            first_visit: "—",
            initiated: "—",
          },
          coGuests: [],
          purpose: {
            ...details.purpose,
            prasadam: "yes",
            requested_by: "organization",
            recommender_contact: "",
            medical: "",
          },
          deposit: 0,
          balance: 0,
          isManual: true,
          status: "approved",
          approvedAt: new Date().toISOString().split("T")[0],
          approvedBy: "Admin (Manual Entry)",
        };
        const bookingId = await createBooking(manualBooking);
        setManualForm({ name: "", email: "", phone: "", id_number: "", checkin: manualForm.checkin, checkin_time: "15:00", checkout: manualForm.checkout, checkout_time: "11:00", guests: "1", room1_checked: false, room2_checked: false, purpose: "seva", notes: "" });
        await loadData();
        try {
          await sendApprovalEmail({ ...manualBooking, id: bookingId });
          showToast("Manual booking entry pushed live. Confirmation email sent.");
        } catch (emailError) {
          console.error("Manual booking confirmation email failed:", emailError);
          showToast(`Manual booking created, but the confirmation email could not be sent: ${emailError.message}`, "error");
        }
        setView("list");
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function handleEditManualBooking(booking) {
    setManualForm({
      name: booking.guest?.full_name || "",
      email: booking.guest?.email || "",
      phone: booking.guest?.phone || "",
      id_number: booking.guest?.id_number === "—" ? "" : booking.guest?.id_number || "",
      checkin: booking.stay?.checkin || "",
      checkin_time: booking.stay?.checkin_time || "15:00",
      checkout: booking.stay?.checkout || "",
      checkout_time: booking.stay?.checkout_time || "11:00",
      guests: String(booking.stay?.guestsCount || 1),
      room1_checked: booking.stay?.room1_checked === true,
      room2_checked: booking.stay?.room2_checked === true,
      purpose: booking.purpose?.type === "darshan" ? "darshan" : "seva",
      notes: booking.purpose?.special || booking.purpose?.recommender_name || "",
    });
    setRequestEditId(null);
    setManualEditId(booking.id);
    setView("manual");
  }

  function handleEditRequestedBooking(booking) {
    setManualForm({
      name: booking.guest?.full_name || "",
      email: booking.guest?.email || "",
      phone: booking.guest?.phone || "",
      id_number: booking.guest?.id_number === "—" ? "" : booking.guest?.id_number || "",
      checkin: booking.stay?.checkin || "",
      checkin_time: booking.stay?.checkin_time || "15:00",
      checkout: booking.stay?.checkout || "",
      checkout_time: booking.stay?.checkout_time || "11:00",
      guests: String(booking.stay?.guestsCount || 1),
      room1_checked: booking.stay?.room1_checked === true,
      room2_checked: booking.stay?.room2_checked === true,
      purpose: ["darshan", "retreat"].includes(booking.purpose?.type) ? booking.purpose.type : "seva",
      notes: booking.purpose?.special || booking.purpose?.recommender_name || "",
    });
    setManualEditId(null);
    setRequestEditId(booking.id);
    setView("manual");
  }

  function handleNewManualBooking() {
    setManualEditId(null);
    setRequestEditId(null);
    setManualForm({
      name: "",
      email: "",
      phone: "",
      id_number: "",
      checkin: "",
      checkin_time: "15:00",
      checkout: "",
      checkout_time: "11:00",
      guests: "1",
      room1_checked: false,
      room2_checked: false,
      purpose: "seva",
      notes: "",
    });
    setView("manual");
  }

  async function handleDeleteManualBooking(booking) {
    const confirmed = window.confirm(
      `Permanently delete manual booking ${booking.id} for ${booking.guest?.full_name || "this guest"}? This also deletes its payment history and cannot be undone.`
    );
    if (!confirmed) return;

    try {
      await deleteManualBooking(booking.id);
      setBookings(previous => previous.filter(item => item.id !== booking.id));
      setSelectedId(null);
      setView("list");
      showToast("Manual booking permanently deleted.");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  var counts = {
    all:        bookings.length,
    pending:    bookings.filter(b => b.status === "pending").length,
    waiting:    bookings.filter(b => b.status === "waiting").length,
    approved:   bookings.filter(b => b.status === "approved").length,
    checkedin:  bookings.filter(b => b.status === "checkedin").length,
    rejected:   bookings.filter(b => b.status === "rejected").length,
    cancelled:  bookings.filter(b => b.status === "cancelled").length,
    checkedout: bookings.filter(b => b.status === "checkedout").length,
  };

  var filtered  = filter === "all" ? bookings : bookings.filter(b => b.status === filter);
  var todayStr  = new Date().toISOString().split("T")[0];
  var todayArr  = bookings.filter(b => b.stay && b.stay.checkin === todayStr && b.status === "approved");
  var todayDep  = bookings.filter(b => b.stay && b.stay.checkout === todayStr && b.status === "checkedin");
  var selectedPayments = Array.isArray(selected?.payments) ? selected.payments : [];
  var selectedAmountPaid = getPaymentTotal(selectedPayments);
  var selectedBalance = Math.max((Number(selected?.total) || 0) - selectedAmountPaid, 0);
  var selectedPaymentStatus = selectedAmountPaid <= 0
    ? "Unpaid"
    : selectedBalance === 0 ? "Paid in full" : "Partially paid";

  var css = [
    "* { box-sizing: border-box; margin: 0; padding: 0; }",
    "body { background: #f5f0e8; }",
    ".ad-input { font-size: 14px; background: #fff; border: 1px solid #e0d4c0; border-radius: 6px; padding: 8px 12px; width: 100%; color: #1a0a00; outline: none; }",
    ".ad-input:focus { border-color: #C4581A; }",
    ".ad-label { font-size: 12px; letter-spacing: 0.06em; color: #7a5c3a; text-transform: uppercase; display: block; margin-bottom: 4px; }",
    ".ad-field { margin-bottom: 12px; }",
    ".btn-approve { background: #2e7d52; color: #fff; border: none; border-radius: 7px; padding: 9px 18px; font-size: 14px; cursor: pointer; }",
    ".btn-approve:hover { background: #245f3e; }",
    ".btn-reject { background: #c0392b; color: #fff; border: none; border-radius: 7px; padding: 9px 18px; font-size: 14px; cursor: pointer; }",
    ".btn-reject:hover { background: #a02020; }",
    ".btn-action { background: #fff; color: #C4581A; border: 1.5px solid #C4581A; border-radius: 7px; padding: 8px 16px; font-size: 14px; cursor: pointer; }",
    ".btn-action:hover { background: #fdf0e4; }",
    ".btn-primary { background: #C4581A; color: #fff; border: none; border-radius: 7px; padding: 9px 20px; font-size: 14px; cursor: pointer; }",
    ".btn-primary:hover { background: #a8450e; }",
    ".btn-pdf { background: #1a4a8a; color: #fff; border: none; border-radius: 7px; padding: 9px 16px; font-size: 14px; cursor: pointer; }",
    ".nav-tab { background: none; border: none; padding: 10px 18px; font-size: 14px; cursor: pointer; border-bottom: 2px solid transparent; color: #9a7a4a; }",
    ".nav-tab.active { color: #C4581A; border-bottom-color: #C4581A; font-weight: 500; }",
    ".stat-card { background: #fff; border-radius: 12px; padding: 18px 20px; border: 1px solid #e8ddd0; cursor: pointer; }",
    ".stat-card:hover { border-color: #C4581A; }",
    ".modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 20px; }",
    ".modal { background: #fff; border-radius: 14px; padding: 28px; max-width: 480px; width: 100%; }",
  ].join(" ");

  return (
    <div style={{ fontFamily: "Georgia, serif", minHeight: "100vh", background: "#f5f0e8", color: DEEP }}>
      <style>{css}</style>

      {/* TOP NAVIGATION HEADER */}
      <div style={{ background: DEEP, borderBottom: "3px solid " + GOLD, padding: "0 24px", display: "flex", justifyContent: "space-between", alignItems: "center", height: 60 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 22 }}>🪷</span>
          <div>
            <div style={{ color: GOLD, fontWeight: 600, fontSize: 15, letterSpacing: "0.08em" }}>ISKCON TOKYO — ADMIN</div>
            <div style={{ color: "#c4a56a", fontSize: 11 }}>{isSuperAdmin ? "👑 SUPER ADMIN" : "🌸 ATITHI SEVA COORDINATOR"}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button onClick={loadData} style={{ background: "none", border: "1px solid #5a3a10", color: "#c4a56a", fontSize: 12, cursor: "pointer", padding: "4px 10px", borderRadius: 6 }}>🔄 Refresh</button>
          <span style={{ color: "#7a5c3a", fontSize: 13 }}>{todayStr}</span>
          <button onClick={onLogout} style={{ background: "none", border: "1px solid #7a5c3a", color: "#c4a56a", fontSize: 13, cursor: "pointer", padding: "4px 14px", borderRadius: 6 }}>Sign Out</button>
        </div>
      </div>

      {/* TABS */}
      <div style={{ background: "#fff", borderBottom: "1px solid #e0d4c0", padding: "0 24px", display: "flex", gap: 4, overflowX: "auto" }}>
        {[
          { id: "dashboard", label: "📊 Dashboard" },
          { id: "list",      label: "📋 All Applications" },
          { id: "calendar",  label: "🗓️ Occupancy Matrix" },
          { id: "blacklist", label: "🚫 Blacklist Policy" },
        ].concat(isSuperAdmin ? [{ id: "manual", label: "✏️ Manual Override" }, { id: "block", label: "🔒 Block Dates" }] : [])
        .map(tab => (
          <button
            key={tab.id}
            className={"nav-tab" + (view === tab.id ? " active" : "")}
            onClick={() => tab.id === "manual" ? handleNewManualBooking() : setView(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div style={{ maxWidth: 1000, margin: "0 auto", padding: "28px 20px 60px" }}>
        {loading && <div style={{ textAlign: "center", padding: 40 }}>🪷 Syncing Firestore Log Layers...</div>}

        {/* VIEW A: DASHBOARD PANEL */}
        {!loading && view === "dashboard" && (
          <div>
            <h2 style={{ fontSize: 24, fontWeight: 600, marginBottom: 14 }}>Dashboard Summary</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 14, marginBottom: 28 }}>
              {[
                { label: "Pending", value: counts.pending, icon: "⏳", color: "#8a6010", status: "pending" },
                { label: "Waiting List", value: counts.waiting, icon: "💜", color: "#6a1b9a", status: "waiting" },
                { label: "Approved Stays", value: counts.approved, icon: "✅", color: GREEN, status: "approved" },
                { label: "Checked In", value: counts.checkedin, icon: "🛎️", color: "#1a4a8a", status: "checkedin" },
              ].map(c => (
                <div key={c.label} className="stat-card" onClick={() => { setFilter(c.status); setView("list"); }}>
                  <div style={{ fontSize: 22, marginBottom: 4 }}>{c.icon}</div>
                  <div style={{ fontSize: 26, fontWeight: 600, color: c.color }}>{c.value}</div>
                  <div style={{ fontSize: 13, color: "#9a7a4a" }}>{c.label}</div>
                </div>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 24 }}>
              <div style={{ background: "#eafaf1", border: "1px solid #60c080", borderRadius: 12, padding: "16px 18px" }}>
                <div style={{ fontWeight: 600, fontSize: 16, color: GREEN, marginBottom: 10 }}>🛎️ Today Arrivals ({todayArr.length})</div>
                {todayArr.length === 0 ? <div style={{ fontSize: 14, color: "#9a7a4a" }}>No arrivals today.</div> : todayArr.map(b => <div key={b.id} style={{ fontSize: 14, padding: "3px 0" }}><strong>{b.guest?.full_name}</strong> — {b.stay?.guestsCount} devotee(s)</div>)}
              </div>
              <div style={{ background: "#fff8e6", border: "1px solid #f0c040", borderRadius: 12, padding: "16px 18px" }}>
                <div style={{ fontWeight: 600, fontSize: 16, color: "#8a6010", marginBottom: 10 }}>👋 Today Departures ({todayDep.length})</div>
                {todayDep.length === 0 ? <div style={{ fontSize: 14, color: "#9a7a4a" }}>No departures today.</div> : todayDep.map(b => <div key={b.id} style={{ fontSize: 14, padding: "3px 0" }}><strong>{b.guest?.full_name}</strong> — Ref: {b.id}</div>)}
              </div>
            </div>

            {counts.pending > 0 && (
              <div style={{ marginTop: 20 }}>
                <h3 style={{ fontSize: 16, color: SAFFRON, marginBottom: 10 }}>⏳ Waiting Applications (First-Come, First-Served)</h3>
                {bookings.filter(b => b.status === "pending").map(b => (
                  <div key={b.id} onClick={() => { setSelectedId(b.id); setView("detail"); }} style={{ background: isUserBlacklisted(b) ? "#fff0f0" : "#fff", border: isUserBlacklisted(b) ? "1px solid " + RED : "1px solid #e8ddd0", padding: 14, borderRadius: 10, cursor: "pointer", marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <strong>{b.guest?.full_name}</strong>
                        {(b.purpose?.special || b.purpose?.medical) && (
                          <span style={{ background: "#fef3c7", color: "#92400e", border: "1px solid #fcd34d", fontSize: 11, padding: "2px 6px", borderRadius: 4, fontWeight: 600 }}>📝 Note</span>
                        )}
                        {isUserBlacklisted(b) && <span style={{ background: RED, color: "#fff", fontSize: 11, padding: "2px 6px", borderRadius: 4 }}>⚠️ BLACKLIST MATCH</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "#9a7a4a", marginTop: 2 }}>ID: {b.id} · Filed: {formatSubmissionTime(b)}</div>
                    </div>
                    <StatusBadge status={b.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* VIEW B: QUEUE LISTING SCREEN */}
        {!loading && view === "list" && (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18, flexWrap: "wrap", gap: 10 }}>
              <h2 style={{ fontSize: 22, fontWeight: 600 }}>All Registrations</h2>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {["all","pending","waiting","approved","checkedin","rejected","cancelled","checkedout"].map(f => (
                  <button key={f} onClick={() => setFilter(f)} style={{ background: filter === f ? SAFFRON : "#fff", color: filter === f ? "#fff" : "#7a5c3a", border: "1px solid " + (filter === f ? SAFFRON : "#e0d4c0"), borderRadius: 20, padding: "5px 14px", fontSize: 13, cursor: "pointer", textTransform: "capitalize" }}>
                    {f === "all" ? `All (${counts.all})` : `${STATUS_COLORS[f]?.label || f} (${counts[f] || 0})`}
                  </button>
                ))}
              </div>
            </div>
            {filtered.length === 0 ? <div style={{ textAlign: "center", color: "#9a7a4a", padding: 30 }}>No applications found.</div> : filtered.map(b => <BookingRow key={b.id} booking={b} onClick={() => { setSelectedId(b.id); setView("detail"); }} />)}
          </div>
        )}

        {/* VIEW C: FULL DETAIL VIEW */}
        {!loading && view === "detail" && selected && (
          <div style={{ background: "#fff", padding: 24, borderRadius: 12, border: "1px solid #e8ddd0" }}>
            <button onClick={() => setView("list")} style={{ background: "none", border: "none", color: SAFFRON, cursor: "pointer", fontSize: 14, marginBottom: 14 }}>← Back to List</button>
            
            {isUserBlacklisted(selected) && (
              <div style={{ background: "#fdf0f0", border: "2px solid " + RED, color: RED, padding: 14, borderRadius: 8, fontWeight: 600, marginBottom: 16 }}>
                ⚠️ BLACKLIST MATCH ALIGNMENT DETECTED: Passport ID or email matched security blacklist parameters.
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
              <div>
                <h2>{selected.guest?.full_name}</h2>
                <span style={{ fontSize: 13, color: "#9a7a4a" }}>System Reference Token: <strong>{selected.id}</strong></span>
              </div>
              <StatusBadge status={selected.status} />
            </div>

            {/* SPECIAL REQUESTS & CARE INSTRUCTIONS BLOCK */}
            {(selected.purpose?.special || selected.purpose?.medical || selected.purpose?.recommender_name) && (
              <div style={{
                background: "#fff9f0",
                border: "1.5px solid #e0c8a8",
                borderRadius: 10,
                padding: "16px",
                marginBlock: "14px"
              }}>
                <div style={{
                  fontWeight: 600,
                  fontSize: 15,
                  color: SAFFRON,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 10
                }}>
                  <span>📝</span> Special Devotee Instructions & Medical Needs
                </div>

                {selected.purpose?.special && (
                  <div style={{ marginBottom: (selected.purpose?.medical || selected.purpose?.recommender_name) ? 10 : 0 }}>
                    <strong style={{ fontSize: 12, color: "#7a5c3a", textTransform: "uppercase", display: "block" }}>
                      Special Request to Admin / Ashram:
                    </strong>
                    <p style={{
                      fontSize: 14,
                      color: DEEP,
                      background: "#fff",
                      padding: "8px 12px",
                      borderRadius: 6,
                      border: "1px solid #faeedd",
                      marginTop: 4,
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.5
                    }}>
                      {selected.purpose.special}
                    </p>
                  </div>
                )}

                {selected.purpose?.medical && (
                  <div style={{ marginBottom: selected.purpose?.recommender_name ? 10 : 0 }}>
                    <strong style={{ fontSize: 12, color: RED, textTransform: "uppercase", display: "block" }}>
                      Medical / Physical Care Considerations:
                    </strong>
                    <p style={{
                      fontSize: 14,
                      color: RED,
                      background: "#fff5f5",
                      padding: "8px 12px",
                      borderRadius: 6,
                      border: "1px solid #fed7d7",
                      marginTop: 4,
                      whiteSpace: "pre-wrap",
                      lineHeight: 1.5
                    }}>
                      {selected.purpose.medical}
                    </p>
                  </div>
                )}

                {selected.purpose?.recommender_name && (
                  <div>
                    <strong style={{ fontSize: 12, color: "#7a5c3a", textTransform: "uppercase", display: "block" }}>
                      Recommending Authority / Temple Reference:
                    </strong>
                    <div style={{ fontSize: 13, color: DEEP, marginTop: 4 }}>
                      {selected.purpose.recommender_name} {selected.purpose.recommender_contact ? `(${selected.purpose.recommender_contact})` : ""}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: "flex", gap: 10, marginBlock: 16, flexWrap: "wrap" }}>
              {(selected.status === "pending" || selected.status === "waiting") && (
                <>
                  <button className="btn-action" onClick={() => handleEditRequestedBooking(selected)}>
                    ✏️ Edit Booking Request
                  </button>
                  <button className="btn-approve" onClick={() => handleApprove(selected.id)}>✅ Approve Request</button>
                  <button className="btn-reject" onClick={() => setRejectModal(true)}>❌ Reject Request</button>
                  <button className="btn-action" onClick={() => setInfoModal(true)}>📧 Request Info</button>
                </>
              )}
              {selected.status === "approved" && (
                <>
                  {!selected.isManual && (
                    <button className="btn-action" onClick={() => handleEditRequestedBooking(selected)}>
                      ✏️ Edit Approved Booking
                    </button>
                  )}
                  <button className="btn-approve" style={{ background: "#1a4a8a" }} onClick={() => handleCheckin(selected.id)}>🛎️ Check In</button>
                  <button className="btn-action" onClick={() => handleNoShow(selected.id)}>⚠️ No Show</button>
                </>
              )}
              {isSuperAdmin && selected.isManual && (
                <>
                  {selected.guest?.email && (
                    <button
                      className="btn-action"
                      disabled={sendingConfirmationId === selected.id}
                      onClick={() => handleResendConfirmation(selected)}
                    >
                      {sendingConfirmationId === selected.id ? "Sending confirmation..." : "✉️ Resend Confirmation"}
                    </button>
                  )}
                  {selected.status === "approved" && (
                    <button className="btn-action" onClick={() => handleEditManualBooking(selected)}>✏️ Edit Manual Booking</button>
                  )}
                  <button
                    className="btn-reject"
                    onClick={() => handleDeleteManualBooking(selected)}
                    style={{ background: "#7f1d1d" }}
                  >
                    Delete Manual Booking
                  </button>
                </>
              )}
              {selected.status === "checkedin" && <button className="btn-primary" onClick={() => handleCheckout(selected.id)}>👋 Check Out</button>}
              <button className="btn-pdf" onClick={() => generateBookingPDF(selected)}>
                {selectedPayments.length ? "Download Payment Summary PDF" : "Download Booking Summary PDF"}
              </button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div>
                <SectionHead>Stay Elements</SectionHead>
                <DetailRow label="Check-in Block" value={selected.stay?.checkin + " @ " + (selected.stay?.checkin_time || "15:00")} />
                <DetailRow label="Check-out Block" value={selected.stay?.checkout + " @ " + (selected.stay?.checkout_time || "11:00")} />
                <DetailRow label="Nights Counter" value={selected.nights} />
                <DetailRow label="Primary Guest Gender" value={formatGuestGender(selected.guest?.gender)} />
                <DetailRow label="Daily Meals Prasadam" value={(selected.purpose?.prasadam || "yes").toUpperCase()} />
                <DetailRow label="Purpose Type" value={(selected.purpose?.type || "seva").toUpperCase()} />
                <DetailRow label="Total Billing (Cash)" value={"¥" + (selected.total || 0).toLocaleString()} />
              </div>
              <div>
                <SectionHead>Rooms Block Map Grid</SectionHead>
                {ROOMS_CATALOG.map(rm => <DetailRow key={rm.id} label={rm.name} value={selected.stay?.[rm.id + "_checked"] ? "BLOCKED 🔒" : "FREE"} />)}
              </div>
            </div>

            <div style={{ marginTop: 16, padding: 16, background: "#fcfaf6", border: "1px solid #e8ddd0", borderRadius: 10 }}>
              <SectionHead>Payment Tracking</SectionHead>
              <DetailRow label="Suggested donation" value={`¥${(Number(selected.total) || 0).toLocaleString()}`} />
              <DetailRow label="Amount received" value={`¥${selectedAmountPaid.toLocaleString()}`} />
              <DetailRow label="Remaining balance" value={`¥${selectedBalance.toLocaleString()}`} />
              {selectedAmountPaid > (Number(selected.total) || 0) && (
                <DetailRow
                  label="Additional contribution"
                  value={`¥${(selectedAmountPaid - (Number(selected.total) || 0)).toLocaleString()}`}
                />
              )}
              <DetailRow label="Payment status" value={selectedPaymentStatus} />

              {selectedPayments.length > 0 ? (
                <div style={{ marginTop: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#7a5c3a", marginBottom: 6 }}>Recorded payments</div>
                  {selectedPayments.map((payment, index) => (
                    <div key={payment.id || index} style={{ padding: "8px 0", borderBottom: "1px solid #f0e8d8", fontSize: 13 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                        <span>{payment.paidAt || "Date not recorded"} · {formatPaymentMethod(payment.method)}</span>
                        <strong>¥{(Number(payment.amount) || 0).toLocaleString()}</strong>
                      </div>
                      {payment.note && <div style={{ color: "#7a5c3a", marginTop: 3 }}>{payment.note}</div>}
                      {payment.recordedBy && <div style={{ color: "#9a7a4a", fontSize: 11, marginTop: 2 }}>Recorded by {payment.recordedBy}</div>}
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: 13, color: "#7a5c3a", marginTop: 10 }}>No payments have been recorded.</p>
              )}

              {selected.status === "checkedout" ? (
                <form onSubmit={handleRecordPayment} style={{ marginTop: 16, paddingTop: 14, borderTop: "1px solid #e8ddd0" }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#7a5c3a", marginBottom: 10 }}>Record a payment</div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                    <label className="ad-field">
                      <span className="ad-label">Amount (JPY)</span>
                      <input
                        className="ad-input"
                        type="number"
                        min="1"
                        step="1"
                        required
                        value={paymentAmount}
                        onChange={event => setPaymentAmount(event.target.value)}
                      />
                    </label>
                    <label className="ad-field">
                      <span className="ad-label">Method</span>
                      <select className="ad-input" value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)}>
                        <option value="cash">Cash</option>
                        <option value="bank_transfer">Bank transfer</option>
                        <option value="other">Other</option>
                      </select>
                    </label>
                    <label className="ad-field">
                      <span className="ad-label">Payment date</span>
                      <input
                        className="ad-input"
                        type="date"
                        required
                        max={localDateString()}
                        value={paymentDate}
                        onChange={event => setPaymentDate(event.target.value)}
                      />
                    </label>
                  </div>
                  <label className="ad-field" style={{ display: "block" }}>
                    <span className="ad-label">Note (optional)</span>
                    <input
                      className="ad-input"
                      type="text"
                      maxLength="300"
                      value={paymentNote}
                      onChange={event => setPaymentNote(event.target.value)}
                    />
                  </label>
                  <button className="btn-primary" type="submit">Add Payment</button>
                </form>
              ) : (
                <p style={{ fontSize: 12, color: "#9a7a4a", marginTop: 12 }}>
                  Payments can be recorded after the guest is checked out.
                </p>
              )}
            </div>

            <div style={{ marginTop: 16, background: "#fcfaf6", padding: 12, borderRadius: 8, border: "1px dashed #e0d4c0" }}>
              <div style={{ fontSize: 14 }}>Passport / Document ID Number: <strong>{selected.guest?.id_number || "—"}</strong></div>
              <div style={{ fontSize: 14, marginTop: 4 }}>Devotee Contact: <strong>{selected.guest?.phone}</strong> · <strong>{selected.guest?.email}</strong></div>
              <div style={{ fontSize: 14, marginTop: 8 }}>
  <strong>Audit Upload Asset:</strong>{" "}
  {selected.guest?.id_data ? (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
      <a
        href={selected.guest.id_data}
        download={selected.guest.id_filename || "guest_id_document"}
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: GREEN, fontWeight: "bold", textDecoration: "underline" }}
      >
        📄 View / Download ({selected.guest.id_filename})
      </a>
      {selected.guest.id_data.startsWith("data:image") && (
        <img
          src={selected.guest.id_data}
          alt="Primary Guest ID"
          style={{ maxWidth: 260, maxHeight: 180, borderRadius: 6, border: "1px solid #7a5c3a", objectFit: "contain", marginTop: 4 }}
        />
      )}
    </span>
  ) : (
    <span style={{ color: "#888", fontStyle: "italic" }}>
      📄 {selected.guest?.id_filename || "No document data stored"}
    </span>
  )}
</div>
            </div>

            {selected.coGuests && selected.coGuests.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <SectionHead>Co-devotees Dynamic Array Submissions ({selected.coGuests.length})</SectionHead>
                {selected.coGuests.map((g, idx) => (
                  <div key={idx} style={{ padding: "8px 0", borderBottom: "0.5px dashed #ebdcb9", fontSize: 14 }}>
                    👤 Guest #{idx + 2}: <strong>{g.full_name}</strong> ({g.age} yrs · {formatGuestGender(g.gender)}) | ID Num: <strong>{g.id_number}</strong><br/>
                    
                    {g.id_data ? (
                      <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                        <a
                          href={g.id_data}
                          download={g.id_filename || `coguest_${idx + 2}_id`}
                          target="_blank"
                          rel="noopener noreferrer"
                          style={{ fontSize: 13, color: GREEN, fontWeight: "bold", textDecoration: "underline" }}
                        >
                          📎 View / Download ({g.id_filename || "Document"})
                        </a>
                        {g.id_data.startsWith("data:image") && (
                          <img
                            src={g.id_data}
                            alt={`Guest #${idx + 2} ID`}
                            style={{ maxWidth: 200, maxHeight: 140, borderRadius: 4, border: "1px solid #7a5c3a", objectFit: "contain", marginTop: 4 }}
                          />
                        )}
                      </div>
                    ) : (
                      <span style={{ fontSize: 12, color: "#888", fontStyle: "italic" }}>
                        📎 Photo Reference: {g.id_filename || "No document data stored"}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* VIEW D: 60-DAY OCCUPANCY MATRIX */}
        {!loading && view === "calendar" && (
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 600, marginBottom: 4 }}>Room Occupancy Matrix</h2>
            <p style={{ fontSize: 14, color: "#9a7a4a", marginBottom: 20 }}>60-day live inventory overview across all 2 ashram segments</p>
            <OccupancyCalendar bookings={bookings} blockedDates={blockedDates} />
          </div>
        )}

        {/* VIEW E: MANUAL OVERRIDE */}
        {!loading && view === "manual" && (isSuperAdmin || requestEditId) && (
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 600, marginBottom: 6 }}>
              {requestEditId
                ? requestBeingEdited?.status === "approved" ? "Edit Approved Booking" : "Edit Booking Request"
                : manualEditId ? "Edit Manual Booking" : "Manual Override Entry"}
            </h2>
            <p style={{ fontSize: 14, color: "#9a7a4a", marginBottom: 20 }}>
              {requestEditId
                ? requestBeingEdited?.status === "approved"
                  ? `Update booking ${requestEditId}. An updated confirmation email will be sent after saving.`
                  : `Update the details for customer request ${requestEditId}. Its status will remain unchanged.`
                : manualEditId
                  ? `Update the details for booking ${manualEditId}.`
                  : "Manually overwrite grid dates. Pushes straight to Firestore."}
            </p>
            <div style={{ background: "#fff", border: "1px solid #e8ddd0", borderRadius: 14, padding: "24px 22px", maxWidth: 560 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
                <div className="ad-field" style={{ gridColumn: "1 / -1" }}><label className="ad-label">Guest Full Name *</label><input className="ad-input" type="text" value={manualForm.name} onChange={e => setManualForm(Object.assign({}, manualForm, { name: e.target.value }))} /></div>
                <div className="ad-field"><label className="ad-label">Email Address *</label><input className="ad-input" type="email" value={manualForm.email} onChange={e => setManualForm(Object.assign({}, manualForm, { email: e.target.value }))} /></div>
                <div className="ad-field"><label className="ad-label">Phone Number</label><input className="ad-input" type="tel" value={manualForm.phone} onChange={e => setManualForm(Object.assign({}, manualForm, { phone: e.target.value }))} /></div>
                <div className="ad-field" style={{ gridColumn: "1 / -1" }}><label className="ad-label">Passport / ID Card Number</label><input className="ad-input" type="text" value={manualForm.id_number} onChange={e => setManualForm(Object.assign({}, manualForm, { id_number: sanitizeIdNumber(e.target.value) }))} /></div>
                <div className="ad-field"><label className="ad-label">Check-in Date *</label><input className="ad-input" type="date" value={manualForm.checkin} onChange={e => setManualForm(Object.assign({}, manualForm, { checkin: e.target.value }))} /></div>
                <div className="ad-field"><label className="ad-label">Check-in Time</label><select className="ad-input" value={manualForm.checkin_time} onChange={e => setManualForm(Object.assign({}, manualForm, { checkin_time: e.target.value }))}>{["13:00","14:00","15:00","16:00","17:00","18:00","19:00","20:00"].map(t => <option key={t} value={t}>{t}</option>)}</select></div>
                <div className="ad-field"><label className="ad-label">Check-out Date *</label><input className="ad-input" type="date" value={manualForm.checkout} onChange={e => setManualForm(Object.assign({}, manualForm, { checkout: e.target.value }))} /></div>
                <div className="ad-field"><label className="ad-label">Check-out Time</label><select className="ad-input" value={manualForm.checkout_time} onChange={e => setManualForm(Object.assign({}, manualForm, { checkout_time: e.target.value }))}>{["08:00","09:00","10:00","11:00","12:00","13:00"].map(t => <option key={t} value={t}>{t}</option>)}</select></div>
                <div className="ad-field"><label className="ad-label">Guests Counter</label><select className="ad-input" disabled={Boolean(requestEditId)} value={manualForm.guests} onChange={e => setManualForm(Object.assign({}, manualForm, { guests: e.target.value }))}>{[1,2,3,4].map(n => <option key={n} value={String(n)}>{n} Devotee(s)</option>)}</select></div>
                <div className="ad-field" style={{ gridColumn: "1 / -1" }}>
                  <span className="ad-label">Rooms to Book *</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginTop: 8 }}>
                    {ROOMS_CATALOG.map(room => {
                      const field = `${room.id}_checked`;
                      return (
                        <label key={room.id} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, color: DEEP }}>
                          <input
                            type="checkbox"
                            checked={manualForm[field]}
                            onChange={event => setManualForm({
                              ...manualForm,
                              [field]: event.target.checked,
                            })}
                          />
                          {room.name}
                        </label>
                      );
                    })}
                  </div>
                  <p style={{ fontSize: 12, color: "#9a7a4a", marginTop: 6 }}>
                    Each room accommodates up to 2 guests. Select both rooms for 3–4 guests.
                  </p>
                </div>
                <div className="ad-field"><label className="ad-label">Purpose Context</label><select className="ad-input" value={manualForm.purpose} onChange={e => setManualForm(Object.assign({}, manualForm, { purpose: e.target.value }))}><option value="seva">Temple Seva (¥2,000/person)</option><option value="darshan">Pilgrimage / Darshan (¥7,000/person)</option><option value="retreat">Spiritual Retreat (¥7,000/person)</option></select></div>
                <div className="ad-field" style={{ gridColumn: "1 / -1" }}><label className="ad-label">Admin Notes</label><textarea className="ad-input" rows={2} value={manualForm.notes} onChange={e => setManualForm(Object.assign({}, manualForm, { notes: e.target.value }))} /></div>
              </div>
              <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                <button className="btn-primary" onClick={handleManualBooking} style={{ flex: 1 }}>
                  {requestEditId || manualEditId ? "Save Booking Changes" : "Push Manual Entry straight to Firestore"}
                </button>
                {(requestEditId || manualEditId) && (
                  <button
                    className="btn-action"
                    onClick={() => {
                      setManualEditId(null);
                      setRequestEditId(null);
                      setView("detail");
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* VIEW F: BLOCK DATES */}
        {!loading && view === "block" && isSuperAdmin && (
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 600, marginBottom: 6 }}>Block Grid Maintenance Dates</h2>
            <p style={{ fontSize: 14, color: "#9a7a4a", marginBottom: 20 }}>Completely lock down both rooms for festivals or systems cleanup blocks.</p>
            <div style={{ background: "#fff", border: "1px solid #e8ddd0", borderRadius: 14, padding: "24px 22px", maxWidth: 440 }}>
              <div className="ad-field">
                <label className="ad-label">Choose Target Lockdown Date</label>
                <input className="ad-input" type="date" value={blockDate} onChange={e => setBlockDate(e.target.value)} />
              </div>
              <button className="btn-primary" onClick={handleCommitBlock}>Commit Global Block</button>
              
              {blockedDates.length > 0 && (
                <div style={{ marginTop: 20 }}>
                  <SectionHead>Active Locked-Out System Parameters</SectionHead>
                  {blockedDates.map(d => (
                    <div key={d} style={{ display: "flex", justifyContent: "space-between", padding: "8px 12px", background: "#fdf0f0", border: "1px solid #e0c0c0", borderRadius: 8, marginBottom: 6, fontSize: 14 }}>
                      <span>🔒 Global Block: <strong>{d}</strong></span>
                      <button onClick={() => handleRemoveBlock(d)} style={{ background: "none", border: "none", color: RED, cursor: "pointer", fontSize: 16 }}>✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* VIEW G: BLACKLIST MANAGER */}
        {!loading && view === "blacklist" && (
          <div>
            <h2 style={{ fontSize: 20, marginBottom: 14 }}>Blacklist Database Flags</h2>
            <div style={{ background: "#fff", padding: 20, borderRadius: 12, border: "1px solid #e8ddd0", maxWidth: 460, marginBottom: 20 }}>
              <div style={{ marginBottom: 10 }}><label className="ad-label">Flag by Email Address</label><input className="ad-input" value={blEmail} onChange={e => setBlEmail(e.target.value)} placeholder="devotee@example.com" /></div>
              <div style={{ marginBottom: 14 }}><label className="ad-label">Flag by Passport / ID Card Number</label><input className="ad-input" value={blIdNum} onChange={e => setBlIdNum(sanitizeIdNumber(e.target.value))} placeholder="Passport String Code ID" /></div>
              <button className="btn-primary" onClick={addPersonToBlacklist}>Commit Banning Query Settings</button>
            </div>
            <h3 style={{ fontSize: 15, marginBottom: 8, color: "#7a5c3a" }}>Active Monitored Banned Entities</h3>
            {blacklist.map((x, i) => (
              <div key={i} style={{ background: "#fff3f3", padding: "10px 14px", borderRadius: 8, border: "1px solid #e0c0c0", marginBottom: 6, fontSize: 14, display: "flex", justifyContent: "space-between" }}>
                <span>🚫 Email: <strong>{x.email || "—"}</strong> | ID Doc Num: <strong>{x.id_number || "—"}</strong></span>
                <button style={{ background: "none", border: "none", color: RED, cursor: "pointer", fontWeight: 600 }} onClick={async () => { await deleteDoc(doc(db, "blacklist", x.email || x.id_number)); await loadData(); showToast("Wiped security flag."); }}>Wipe</button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* REJECTION MODAL */}
      {rejectModal && (
        <div className="modal-bg">
          <div className="modal">
            <h3 style={{ fontSize: 18, color: RED, marginBottom: 8 }}>Rejection Reason</h3>
            <textarea className="ad-input" rows={3} value={rejectReason} onChange={e => setRejectReason(e.target.value)} placeholder="State reason..." style={{ marginBottom: 12 }} />
            <div style={{ display: "flex", gap: 10 }}><button className="btn-reject" onClick={() => handleReject(selectedId)}>Confirm Rejection</button><button className="btn-approve" style={{ background: "#999" }} onClick={() => setRejectModal(false)}>Cancel</button></div>
          </div>
        </div>
      )}

      {/* INFO MODAL */}
      {infoModal && (
        <div className="modal-bg">
          <div className="modal">
            <h3 style={{ fontSize: 18, marginBottom: 8 }}>Enquire Guest Information</h3>
            <textarea className="ad-input" rows={3} value={infoMsg} onChange={e => setInfoMsg(e.target.value)} style={{ marginBottom: 12 }} />
            <div style={{ display: "flex", gap: 10 }}><button className="btn-primary" onClick={() => { showToast("Message dispatched."); setInfoModal(false); setInfoMsg(""); }}>Dispatch</button><button className="btn-action" onClick={() => setInfoModal(false)}>Cancel</button></div>
          </div>
        </div>
      )}

      {/* TOAST SYSTEM */}
      {toast.msg && (
        <div style={{ position: "fixed", bottom: 28, left: "50%", transform: "translateX(-50%)", background: toast.type === "error" ? RED : DEEP, color: "#fff", padding: "12px 24px", borderRadius: 10, fontSize: 15, boxShadow: "0 4px 20px rgba(0,0,0,0.3)", zIndex: 2000, border: "1px solid " + GOLD }}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}