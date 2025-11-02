# reminder_service.py
import os
import logging
from contextlib import contextmanager
from datetime import datetime, timezone, timedelta
from urllib.parse import quote_plus

import psycopg2
import psycopg2.extras
from celery import Celery
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
import smtplib

# Timezone definition
IST = timezone(timedelta(hours=5, minutes=30))

# timezone support
try:
    from zoneinfo import ZoneInfo  # Python 3.9+
except Exception:
    ZoneInfo = None

# -------------------------
# CONFIG (edit or use env)
# -------------------------
CONFIG = {
    "DB_DSN": os.getenv("DB_DSN", "dbname=video_kyc user=postgres password=admin@753 host=164.52.217.141 port=6432"),
    # Redis with auth + custom port example: redis://:PASSWORD@localhost:5379/0
    "BROKER_URL": os.getenv("BROKER_URL", "redis://:dtuser%40123@localhost:5379/0"),
    "RESULT_BACKEND": os.getenv("RESULT_BACKEND", "redis://:dtuser@123@localhost:5379/1"),
    "SMTP_HOST": os.getenv("SMTP_HOST", "smtp.gmail.com"),
    "SMTP_PORT": int(os.getenv("SMTP_PORT", 587)),
    "SMTP_USER": os.getenv("SMTP_USER", "nvnlsindhu1@gmail.com"),
    "SMTP_PASS": os.getenv("SMTP_PASS", "ckzo htkb gpmc shvd"),
    "FROM_EMAIL": os.getenv("FROM_EMAIL", "noreply@digitaltrust.com"),
    "BASE_URL": os.getenv("BASE_URL", "https://uaeid-stg.digitaltrusttech.com:3000/UserVideoKyc/#"),
    # Optional logo to display in HTML email (absolute URL)
    "LOGO_URL": os.getenv("LOGO_URL", ""),

    # --- timing/configurable values ---
    # minutes before appointment to send confirmation reminder
    "CONFIRM_LEAD_MINUTES": int(os.getenv("CONFIRM_LEAD_MINUTES", 60)),
    # minutes before appointment to send videocall reminder
    "VIDEOCALL_LEAD_MINUTES": int(os.getenv("VIDEOCALL_LEAD_MINUTES", 35)),
    # window (minutes) used by fallback check to look ahead for missing reminders
    "FALLBACK_WINDOW_MINUTES": int(os.getenv("FALLBACK_WINDOW_MINUTES", 65)),
    # how many minutes the confirmation link is valid (used in email copy)
    "CONFIRM_LINK_EXPIRY_MINUTES": int(os.getenv("CONFIRM_LINK_EXPIRY_MINUTES", 30)),

    # Fallback buffer - kept for compatibility
    "FALLBACK_BUFFER_MINUTES": int(os.getenv("FALLBACK_BUFFER_MINUTES", 5)),
    # Periodic check interval seconds
    "FALLBACK_INTERVAL_SECONDS": int(os.getenv("FALLBACK_INTERVAL_SECONDS", 300)),
}

# -------------
# Logging
# -------------
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("reminder_service")

# -------------------------
# DB helpers (psycopg2)
# -------------------------
@contextmanager
def get_conn():
    conn = psycopg2.connect(CONFIG["DB_DSN"])
    try:
        yield conn
    finally:
        conn.close()

def fetchone(query, params=()):
    with get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(query, params)
            return cur.fetchone()

def fetchall(query, params=()):
    with get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(query, params)
            return cur.fetchall()

def execute(query, params=()):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(query, params)
        conn.commit()

# appointment_reminder_jobs helpers
def insert_reminder_job(appointment_id, job_id, scheduled_at, job_type="celery"):
    q = """
    INSERT INTO appointment_reminder_jobs
      (appointment_id, job_id, job_type, scheduled_at, status, tries, created_at, updated_at)
    VALUES (%s, %s, %s, %s, 'scheduled', 0, now(), now())
    RETURNING id, job_id
    """
    return fetchone(q, (appointment_id, job_id, job_type, scheduled_at))

def mark_reminder_job_sent(job_id):
    q = """
    UPDATE appointment_reminder_jobs
    SET status = 'sent', tries = COALESCE(tries,0) + 1, updated_at = now()
    WHERE job_id = %s
    RETURNING id
    """
    return fetchone(q, (job_id,))

def increment_reminder_job_try(job_id):
    q = """
    UPDATE appointment_reminder_jobs
    SET tries = COALESCE(tries,0) + 1, updated_at = now()
    WHERE job_id = %s
    RETURNING id
    """
    return fetchone(q, (job_id,))

def mark_reminder_job_revoked(job_id):
    q = """
    UPDATE appointment_reminder_jobs
    SET status = 'revoked', updated_at = now()
    WHERE job_id = %s
    RETURNING id
    """
    return fetchone(q, (job_id,))

def exists_scheduled_job_for_appointment(appointment_id):
    q = """
    SELECT 1 FROM appointment_reminder_jobs
    WHERE appointment_id = %s AND status = 'scheduled'
    LIMIT 1
    """
    row = fetchone(q, (appointment_id,))
    return row is not None

# -------------------------
# Link generation (Option 1)
# Mirrors JS generateLink(kind, userId)
# -------------------------
def generate_link(kind, user_id):
    """
    kind: 'confirm' or 'videocall'
    user_id: text
    returns: absolute URL string or None
    """
    if not user_id:
        raise ValueError("user_id is required")
    if kind not in ("confirm", "videocall"):
        raise ValueError("invalid kind")

    base = CONFIG["BASE_URL"].rstrip("/")

    if kind == "confirm":
        q = "SELECT kyc_id FROM user_data WHERE user_id = %s LIMIT 1"
        row = fetchone(q, (user_id,))
        if not row:
            return None
        kyc_id = str(row.get("kyc_id"))
        return f"{base}/confirm-slot/{quote_plus(kyc_id)}"

    # videocall
    q = """
    SELECT room_id
    FROM video_rooms
    WHERE user_id = %s AND (status = 'active' OR status IS NULL)
    ORDER BY created_at DESC, id DESC
    LIMIT 1
    """
    row = fetchone(q, (user_id,))
    if not row:
        return None
    room_id = str(row.get("room_id"))
    return f"{base}/videocall/{quote_plus(room_id)}/{quote_plus(user_id)}"

# -------------------------
# Email helpers (HTML + text)
# -------------------------
def to_user_local_string(dt_tzaware, tzname=None):
    """
    Return a readable local time string for dt_tzaware.
    If tzname is provided and zoneinfo is available, convert to that zone.
    Otherwise returns formatted IST time.
    """
    if dt_tzaware is None:
        return ""
    try:
        if tzname and ZoneInfo is not None:
            tz = ZoneInfo(tzname)
        else:
            tz = IST
        local_dt = dt_tzaware.astimezone(tz)
        return local_dt.strftime("%A, %b %d, %Y at %I:%M %p %Z")
    except Exception:
        # fallback - format using IST
        return dt_tzaware.astimezone(IST).strftime("%A, %b %d, %Y at %I:%M %p %Z")

def build_confirmation_email(name, start_local, confirm_url=None, videocall_url=None, logo_url=None, expiry_minutes=None):
    """
    Returns (plain_text, html) tuple.
    start_local should be a formatted string, not a datetime.
    expiry_minutes: int or None - show "expires in X minutes" message when provided.
    """
    expiry_msg = ""
    if expiry_minutes:
        expiry_msg = f"Note: This confirmation link will expire in {expiry_minutes} minutes."

    # --- Plain-text fallback (matches HTML content) ---
    plain_lines = []
    plain_lines.append(f"Hi {name},")
    plain_lines.append("")
    plain_lines.append(f"This is a reminder for your appointment on {start_local}.")
    plain_lines.append("")
    plain_lines.append("Please confirm your slot to avoid cancellation.")
    plain_lines.append("")

    if confirm_url:
        plain_lines.append("Confirm slot:")
        plain_lines.append(confirm_url)
        plain_lines.append("")

    if videocall_url:
        plain_lines.append("Join video call:")
        plain_lines.append(videocall_url)
        plain_lines.append("")

    if expiry_msg:
        plain_lines.append(expiry_msg)
        plain_lines.append("")

    plain_lines.append("Please ensure your camera and microphone are ready for the call.")
    plain_lines.append("")
    plain_lines.append("If you did not request this, please ignore this email.")
    plain_lines.append("")
    plain_lines.append("Thanks,")
    plain_lines.append("KYC Team")
    plain_lines.append("")
    plain_lines.append(f"(c) {datetime.now().year} Your Company  {CONFIG.get('BASE_URL')}")
    plain_text = "\n".join(plain_lines)

    # --- HTML template (inline styles) ---
    logo_html = (
        f'<img src="{logo_url}" alt="Company Logo" style="max-width:140px;height:auto;border:none;display:block;margin:0 auto 12px;" />'
        if logo_url else ""
    )

    primary = "#0b76ef"
    # button styles
    btn_primary = (
        "display:inline-block;padding:12px 22px;border-radius:8px;"
        f"background:{primary};color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;"
    )
    btn_secondary = (
        "display:inline-block;padding:10px 18px;border-radius:8px;"
        "background:#ffffff;color:#0b76ef;border:1px solid #dbe9ff;text-decoration:none;font-weight:600;font-size:14px;"
    )

    # Build CTA buttons
    primary_button_html = f'<a href="{confirm_url}" style="{btn_primary}">Confirm slot</a>' if confirm_url else ""
    secondary_button_html = f'<a href="{videocall_url}" style="{btn_secondary}">Join video call</a>' if videocall_url else ""

    # Main HTML (uses &copy; entity to avoid encoding issues)
    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Appointment reminder</title>
</head>
<body style="margin:0;padding:20px;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#222;">
  <center style="width:100%;table-layout:fixed;">
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:640px;margin:0 auto;">
      <tr>
        <td style="padding:18px 12px;">
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
                 style="background:#ffffff;border-radius:10px;overflow:hidden;box-shadow:0 6px 18px rgba(20,20,20,0.06);">
            <tr>
              <td style="padding:28px 24px 6px;text-align:center;">
                {logo_html}
                <h1 style="margin:10px 0 0;font-size:20px;font-weight:700;color:#111;">Slot confirmation reminder</h1>
              </td>
            </tr>

            <tr>
              <td style="padding:14px 24px 20px;">
                <p style="margin:0 0 12px;font-size:15px;color:#333;">
                  Hi <strong>{name}</strong>,
                </p>

                <p style="margin:0 0 16px;font-size:15px;color:#555;line-height:1.45;">
                  This is a reminder for your appointment on <strong>{start_local}</strong>.
                  Please confirm your slot to avoid cancellation.
                </p>

                <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:18px 0;">
                  <tr>
                    <td align="center">
                      {primary_button_html}
                    </td>
                  </tr>
                  <tr>
                    <td align="center" style="padding-top:12px;">
                      {secondary_button_html}
                    </td>
                  </tr>
                  <tr>
                    <td style="padding-top:14px;text-align:center;">
                      <p style="margin:0;color:#777;font-size:13px;">{expiry_msg if expiry_msg else ""}</p>
                    </td>
                  </tr>
                </table>

                <p style="margin:14px 0 0;color:#666;font-size:13px;line-height:1.4;">
                  Please ensure your camera and microphone are ready for the call.
                </p>

                <hr style="border:none;border-top:1px solid #eef2f6;margin:20px 0;" />

                <p style="margin:0;color:#999;font-size:12px;text-align:center;">
                  If you did not request this, please ignore this email.
                </p>
              </td>
            </tr>

            <tr>
              <td style="background:#fafafa;padding:14px 20px;text-align:center;font-size:12px;color:#9aa0a6;">
                &copy; {datetime.now().year} Your Company  <a href="{CONFIG.get('BASE_URL')}" style="color:#9aa0a6;text-decoration:underline;">Visit site</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </center>
</body>
</html>
"""

    return plain_text, html


def send_email_html(to_email, subject, plain_text_body, html_body):
    """
    Sends a multipart/alternative email (plain text + html).
    """
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = CONFIG["FROM_EMAIL"]
    msg["To"] = to_email

    part1 = MIMEText(plain_text_body, "plain")
    part2 = MIMEText(html_body, "html")
    msg.attach(part1)
    msg.attach(part2)

    s = smtplib.SMTP(CONFIG["SMTP_HOST"], CONFIG["SMTP_PORT"], timeout=30)
    try:
        s.starttls()
        s.login(CONFIG["SMTP_USER"], CONFIG["SMTP_PASS"])
        s.send_message(msg)
    finally:
        s.quit()

# Keep old simple send_email for backwards compatibility (not used)
def send_email(to_email, subject, body):
    msg = MIMEText(body)
    msg["Subject"] = subject
    msg["From"] = CONFIG["FROM_EMAIL"]
    msg["To"] = to_email
    s = smtplib.SMTP(CONFIG["SMTP_HOST"], CONFIG["SMTP_PORT"], timeout=30)
    try:
        s.starttls()
        s.login(CONFIG["SMTP_USER"], CONFIG["SMTP_PASS"])
        s.send_message(msg)
    finally:
        s.quit()

# -------------------------
# Celery app & config
# -------------------------
# make the app name match the module for clarity
app = Celery("reminder_service", broker=CONFIG["BROKER_URL"], backend=CONFIG["RESULT_BACKEND"])
app.conf.enable_utc = True
app.conf.timezone = "Asia/Kolkata"
app.conf.task_acks_late = True
app.conf.worker_prefetch_multiplier = 1

# -------------------------
# Celery tasks
# -------------------------
@app.task(bind=True, max_retries=3, default_retry_delay=60)
def send_reminder(self, appointment_id):
    """
    Confirmation reminder: configurable lead before start_time.
    Sends confirm link + videocall link (if present).
    """
    try:
        # load appointment
        appt_q = """
        SELECT id, user_id, start_time, status, reminder_job_id, confirmation_sent_at
        FROM appointments WHERE id = %s
        """
        appt = fetchone(appt_q, (appointment_id,))
        if not appt:
            logger.info("send_reminder: appointment %s not found", appointment_id)
            return "appointment_not_found"

        # Skip if already sent
        if appt["confirmation_sent_at"] is not None:
            logger.info("send_reminder: appointment %s already has confirmation_sent_at", appointment_id)
            if getattr(self.request, "id", None):
                try:
                    mark_reminder_job_sent(self.request.id)
                except Exception:
                    logger.exception("failed to mark reminder job sent for %s", self.request.id)
            return "already_sent"

        if appt["status"] != "scheduled":
            logger.info("send_reminder: appointment %s status is %s; skipping", appointment_id, appt["status"])
            if getattr(self.request, "id", None):
                try:
                    mark_reminder_job_sent(self.request.id)
                except Exception:
                    logger.exception("failed to mark reminder job sent for %s", self.request.id)
            return "not_scheduled"

        # load user
        user_q = "SELECT user_id, email, name FROM user_data WHERE user_id = %s"
        user = fetchone(user_q, (appt["user_id"],))
        if not user or not user.get("email"):
            logger.warning("send_reminder: no email for appointment %s user %s", appointment_id, appt["user_id"])
            if getattr(self.request, "id", None):
                try:
                    mark_reminder_job_sent(self.request.id)
                except Exception:
                    logger.exception("failed to mark reminder job sent for %s", self.request.id)
            return "no_email"

        # Generate links (confirm + videocall optional)
        try:
            confirm_url = generate_link("confirm", appt["user_id"])
        except Exception:
            logger.exception("generate_link(confirm) failed for user %s", appt["user_id"])
            confirm_url = None
        try:
            videocall_url = generate_link("videocall", appt["user_id"])
        except Exception:
            logger.exception("generate_link(videocall) failed for user %s", appt["user_id"])
            videocall_url = None

        # Compose & send (HTML + plain-text)
        subject = "Appointment reminder"
        # try to format in user's tz if you store it later; for now use UTC/IST display logic
        start_local = to_user_local_string(appt["start_time"], None)
        plain_text, html = build_confirmation_email(
            user.get("name", ""),
            start_local,
            confirm_url,
            videocall_url,
            CONFIG.get("LOGO_URL") or None,
            expiry_minutes=CONFIG.get("CONFIRM_LINK_EXPIRY_MINUTES")
        )

        logger.info("send_reminder: sending email to %s for appointment %s", user["email"], appointment_id)
        send_email_html(user["email"], subject, plain_text, html)

        # Mark appointment as sent and clear reminder job id
        update_q = """
        UPDATE appointments
        SET confirmation_sent_at = now(), reminder_job_id = NULL, updated_at = now()
        WHERE id = %s
        """
        execute(update_q, (appointment_id,))

        # Update job row as sent
        if getattr(self.request, "id", None):
            try:
                mark_reminder_job_sent(self.request.id)
            except Exception:
                logger.exception("failed to mark_reminder_job_sent for %s", self.request.id)

        logger.info("send_reminder: finished for appointment %s", appointment_id)
        return "sent"

    except Exception as exc:
        logger.exception("send_reminder: exception for appointment %s", appointment_id)
        # increment tries in job table (best effort)
        try:
            if getattr(self.request, "id", None):
                increment_reminder_job_try(self.request.id)
        except Exception:
            logger.exception("failed to increment_reminder_job_try for %s", getattr(self.request, "id", None))
        # let Celery retry according to its policy
        raise self.retry(exc=exc)

@app.task(bind=True, max_retries=3, default_retry_delay=60)
def send_videocall_reminder(self, appointment_id):
    """
    Videocall reminder: sends only the videocall link and logs job as type 'videocall'.
    Only send when appointment.status == 'confirmed'.
    """
    try:
        appt_q = """
        SELECT id, user_id, start_time, status
        FROM appointments WHERE id = %s
        """
        appt = fetchone(appt_q, (appointment_id,))
        if not appt:
            logger.info("send_videocall_reminder: appointment %s not found", appointment_id)
            return "appointment_not_found"

        # Only send videocall when appointment is confirmed
        if appt["status"] != "confirmed":
            logger.info("send_videocall_reminder: appointment %s status is %s; skipping (requires 'confirmed')",
                        appointment_id, appt["status"])
            return "not_confirmed"

        # Get user info
        user = fetchone("SELECT name, email FROM user_data WHERE user_id = %s", (appt["user_id"],))
        if not user or not user.get("email"):
            logger.warning("send_videocall_reminder: missing email for user %s", appt["user_id"])
            return "no_email"

        videocall_url = generate_link("videocall", appt["user_id"])
        if not videocall_url:
            logger.warning("send_videocall_reminder: no videocall link for user %s", appt["user_id"])
            return "no_videocall_link"

        subject = "Your Video KYC call is starting soon"
        start_local = to_user_local_string(appt["start_time"], None)

        # build html email with only videocall button
        plain_text, html = build_confirmation_email(
            user.get("name", ""),
            start_local,
            confirm_url=None,
            videocall_url=videocall_url,
            logo_url=CONFIG.get("LOGO_URL") or None,
            expiry_minutes=CONFIG.get("CONFIRM_LINK_EXPIRY_MINUTES")
        )

        logger.info("send_videocall_reminder: sending email to %s for appointment %s", user["email"], appointment_id)
        send_email_html(user["email"], subject, plain_text, html)

        # Track the videocall job in appointment_reminder_jobs
        if getattr(self.request, "id", None):
            try:
                insert_reminder_job(appointment_id, self.request.id, datetime.now(IST), job_type="videocall")
                mark_reminder_job_sent(self.request.id)
            except Exception:
                logger.exception("Failed to record videocall reminder job for %s", self.request.id)

        logger.info("send_videocall_reminder: done for appointment %s", appointment_id)
        return "sent"

    except Exception as exc:
        logger.exception("send_videocall_reminder: exception for %s", appointment_id)
        if getattr(self.request, "id", None):
            try:
                increment_reminder_job_try(self.request.id)
            except Exception:
                logger.exception("failed to increment try for %s", getattr(self.request, "id", None))
        raise self.retry(exc=exc)

# -------------------------
# Periodic fallback tasks
# -------------------------
@app.on_after_configure.connect
def setup_periodic_tasks(sender, **kwargs):
    sender.add_periodic_task(CONFIG["FALLBACK_INTERVAL_SECONDS"], check_and_send_missed_reminders.s(),
                             name="check missed reminders every {}s".format(CONFIG["FALLBACK_INTERVAL_SECONDS"]))

@app.task
def check_and_send_missed_reminders():
    """
    Fallback: finds appointments without a scheduled job and within configured fallback window,
    schedules send_reminder and/or send_videocall_reminder as appropriate.
    """
    now = datetime.now(IST)
    window_end = now + timedelta(minutes=CONFIG["FALLBACK_WINDOW_MINUTES"])

    q = """
    SELECT a.id, a.start_time, a.user_id
    FROM appointments a
    LEFT JOIN appointment_reminder_jobs j
      ON j.appointment_id = a.id AND j.status = 'scheduled'
    WHERE a.confirmation_sent_at IS NULL
      AND a.status = 'scheduled'
      AND a.start_time BETWEEN %s AND %s
      AND j.id IS NULL
    """
    appts = fetchall(q, (now, window_end))
    logger.info("check_and_send_missed_reminders: found %d appointments needing reminders", len(appts))
    for appt in appts:
      try:
          # compute reminder time based on configured lead
          confirm_lead = CONFIG["CONFIRM_LEAD_MINUTES"]
          reminder_time = appt["start_time"] - timedelta(minutes=confirm_lead)
          now_local = datetime.now(IST)

          if reminder_time <= now_local + timedelta(seconds=10):
              res = send_reminder.apply_async(args=(appt["id"],))
          else:
              res = send_reminder.apply_async(args=(appt["id"],), eta=reminder_time)
          job_id = res.id
          # record scheduled time as reminder_time (best-effort)
          insert_reminder_job(appt["id"], job_id, reminder_time)

          # store reminder_job_id on appointment (best-effort)
          try:
              execute("UPDATE appointments SET reminder_job_id = %s, updated_at = now() WHERE id = %s", (job_id, appt["id"]))
          except Exception:
              logger.exception("failed to store reminder_job_id on appointment %s", appt["id"])

          # For videocall: only schedule if appointment is currently confirmed.
          # Re-fetch the appointment status to avoid stale state
          appt_now = fetchone("SELECT status, start_time FROM appointments WHERE id = %s", (appt["id"],))
          if appt_now and appt_now.get("status") == "confirmed":
              videocall_eta = appt_now["start_time"] - timedelta(minutes=CONFIG["VIDEOCALL_LEAD_MINUTES"])
              res2 = send_videocall_reminder.apply_async(
                  args=(appt["id"],),
                  eta=videocall_eta if videocall_eta > now_local else None
              )
              job2_id = res2.id
              insert_reminder_job(appt["id"], job2_id, videocall_eta, job_type="videocall")
      except Exception:
          logger.exception("failed scheduling fallback reminders for appointment %s", appt["id"])

# -------------------------
# Scheduler helpers (call from your app)
# -------------------------
def _revoke_task(task_id):
    if not task_id:
        return
    try:
        logger.info("revoking task %s", task_id)
        app.control.revoke(task_id, terminate=False)
        try:
            mark_reminder_job_revoked(task_id)
        except Exception:
            logger.exception("failed to mark_reminder_job_revoked for %s", task_id)
    except Exception:
        logger.exception("Failed to revoke task %s", task_id)

def schedule_reminder_for_appointment(appointment_id):
    """
    Schedule confirmation reminder at start_time - configured lead minutes.
    """
    appt_q = "SELECT id, start_time, reminder_job_id, status FROM appointments WHERE id = %s"
    appt = fetchone(appt_q, (appointment_id,))
    if not appt:
        raise ValueError("appointment not found")

    # revoke previous scheduled job if present
    prev = appt.get("reminder_job_id")
    if prev:
        _revoke_task(prev)

    if appt["status"] != "scheduled":
        execute("UPDATE appointments SET reminder_job_id = NULL, updated_at = now() WHERE id = %s", (appointment_id,))
        return None

    start_time = appt["start_time"]
    reminder_time = start_time - timedelta(minutes=CONFIG["CONFIRM_LEAD_MINUTES"])
    now = datetime.now(IST)

    # Avoid double-scheduling using appointment_reminder_jobs
    if exists_scheduled_job_for_appointment(appointment_id):
        logger.info("appointment %s already has a scheduled job; returning existing reminder_job_id", appointment_id)
        return appt.get("reminder_job_id")

    if reminder_time <= now + timedelta(seconds=10):
        res = send_reminder.apply_async(args=(appointment_id,))
    else:
        res = send_reminder.apply_async(args=(appointment_id,), eta=reminder_time)

    job_id = res.id
    try:
        insert_reminder_job(appointment_id, job_id, reminder_time)
    except Exception:
        logger.exception("failed to insert_reminder_job for appointment %s job %s", appointment_id, job_id)

    try:
        execute("UPDATE appointments SET reminder_job_id = %s, updated_at = now() WHERE id = %s", (job_id, appointment_id))
    except Exception:
        logger.exception("failed to store reminder_job_id on appointment %s", appointment_id)

    logger.info("scheduled reminder for appointment %s as job %s at %s", appointment_id, job_id, reminder_time.isoformat())
    return job_id

def schedule_videocall_reminder(appointment_id):
    """
    Schedule the videocall reminder at configured lead (default 35 minutes).
    Only schedule if appointment.status == 'confirmed'.
    """
    appt = fetchone("SELECT id, start_time, status FROM appointments WHERE id = %s", (appointment_id,))
    if not appt:
        raise ValueError("appointment not found")

    # Only schedule videocall reminders for confirmed appointments
    if appt["status"] != "confirmed":
        logger.info("schedule_videocall_reminder: appointment %s status is %s; not scheduling (requires 'confirmed')",
                    appointment_id, appt["status"])
        return None

    reminder_time = appt["start_time"] - timedelta(minutes=CONFIG["VIDEOCALL_LEAD_MINUTES"])
    now = datetime.now(IST)

    if reminder_time <= now + timedelta(seconds=10):
        res = send_videocall_reminder.apply_async(args=(appointment_id,))
    else:
        res = send_videocall_reminder.apply_async(args=(appointment_id,), eta=reminder_time)

    job_id = res.id
    try:
        insert_reminder_job(appointment_id, job_id, reminder_time, job_type="videocall")
    except Exception:
        logger.exception("failed to insert videocall job for appointment %s job %s", appointment_id, job_id)

    logger.info("scheduled videocall reminder for appointment %s as job %s at %s", appointment_id, job_id, reminder_time.isoformat())
    return job_id


def cancel_reminder_for_appointment(appointment_id):
    """
    Revoke scheduled reminders and clear appointments.reminder_job_id.
    """
    appt_q = "SELECT reminder_job_id FROM appointments WHERE id = %s"
    appt = fetchone(appt_q, (appointment_id,))
    if not appt:
        return
    job_id = appt.get("reminder_job_id")
    if job_id:
        _revoke_task(job_id)
    try:
        execute("UPDATE appointments SET reminder_job_id = NULL, updated_at = now() WHERE id = %s", (appointment_id,))
    except Exception:
        logger.exception("failed to clear reminder_job_id for appointment %s", appointment_id)
    logger.info("cancel_reminder_for_appointment: done for %s", appointment_id)

# -------------------------
# Simple CLI for quick test
# -------------------------
def _print_usage():
    print("Usage:")
    print("  python reminder_service.py schedule <appointment_id>     # schedule confirmation (configured lead before)")
    print("  python reminder_service.py videocall <appointment_id>    # schedule videocall (lead configured in file)")
    print("  python reminder_service.py cancel <appointment_id>       # cancel reminder")
    print("  python reminder_service.py check                         # run one-time fallback check")

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 2:
        _print_usage()
        sys.exit(1)

    cmd = sys.argv[1].lower()
    if cmd == "schedule" and len(sys.argv) == 3:
        appointment_id = int(sys.argv[2])
        job = schedule_reminder_for_appointment(appointment_id)
        print("Scheduled confirmation job:", job)
    elif cmd == "videocall" and len(sys.argv) == 3:
        appointment_id = int(sys.argv[2])
        job = schedule_videocall_reminder(appointment_id)
        print("Scheduled videocall job:", job)
    elif cmd == "cancel" and len(sys.argv) == 3:
        appointment_id = int(sys.argv[2])
        cancel_reminder_for_appointment(appointment_id)
        print("Canceled reminder for", appointment_id)
    elif cmd == "check":
        print("Running one-time fallback check...")
        check_and_send_missed_reminders.apply()
        print("done")
    else:
        _print_usage()
        sys.exit(1)
