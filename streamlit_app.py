"""Dashboard penjualan Sarkop (Streamlit)."""

import html
import os
import time
from datetime import date, datetime, timedelta, timezone

import streamlit as st

# Salin st.secrets ke environment sebelum konfigurasi dibaca (Streamlit Cloud).
try:
    for _k, _v in st.secrets.items():
        if isinstance(_v, (str, int, float)):
            os.environ.setdefault(_k, str(_v))
except Exception:  # secrets.toml tidak ada -> pakai .env / environment
    pass

import altair as alt  # noqa: E402
import pandas as pd  # noqa: E402
import requests  # noqa: E402

from sarkop import config, metrics, pipeline, snapshot  # noqa: E402
from sarkop import supabase_client as sb  # noqa: E402
from sarkop.constants import (  # noqa: E402
    DAYS_ID,
    HOUR_CYCLE,
    SHIFT_COLORS,
    SHIFT_COLORS_DARK,
    SHIFT_NAMES,
    SHIFTS,
    STORE_COLORS,
    STORE_COLORS_DARK,
    shift_hours,
)

st.set_page_config(
    page_title="Dashboard Penjualan Sarkop",
    layout="wide",
    initial_sidebar_state="collapsed",
)

WIB = timezone(timedelta(hours=7))
ALL = "Semua cabang"
HOUR_LABELS = [f"{h:02d}" for h in HOUR_CYCLE]

SHIFT_PALETTE = {
    "light": {
        "Shift 1": ("#9A7B38", "#F4EFE2", "#6E5621"),
        "Shift 2": ("#2D5A44", "#E6EFEA", "#1F4130"),
        "Shift 3": ("#2E6472", "#E6F0F2", "#1F4853"),
        "Shift 4": ("#B85D3B", "#F6EAE5", "#873E23"),
        "Shift 5": ("#525B66", "#ECEEF0", "#394049"),
    },
    "dark": {
        "Shift 1": ("#C8A45D", "rgba(200, 164, 93, 0.16)", "#DFC285"),
        "Shift 2": ("#529E78", "rgba(82, 158, 120, 0.16)", "#83C4A3"),
        "Shift 3": ("#5B9AA9", "rgba(91, 154, 169, 0.16)", "#8DC2CE"),
        "Shift 4": ("#D47A55", "rgba(212, 122, 85, 0.16)", "#E6A387"),
        "Shift 5": ("#8A94A0", "rgba(138, 148, 160, 0.16)", "#B6BEC7"),
    },
}

GANTT_SPANS = {
    "Shift 1": (1, 9),
    "Shift 2": (3, 11),
    "Shift 3": (9, 17),
    "Shift 4": (13, 21),
    "Shift 5": (17, 25),
}


# ------------------------------------------------------------------ tema & format
def is_dark_theme() -> bool:
    try:
        return getattr(st.context.theme, "type", None) == "dark"
    except Exception:
        return False


def theme_tokens(dark: bool) -> dict[str, str]:
    if dark:
        return {
            "bg": "#141615",
            "surface": "#1C1F1D",
            "muted_bg": "#252926",
            "border": "#2E332F",
            "border_strong": "#414842",
            "ink": "#ECEAE4",
            "muted": "#9A9E97",
            "grid": "rgba(154, 158, 151, 0.15)",
            "tab_active": "#ECEAE4",
            "ts": STORE_COLORS_DARK["Sarkop Tanjung Satu"],
            "jtn": STORE_COLORS_DARK["Sarkop Jatinangor"],
            "dim_bar": "#343A36",
            "primary_bar": "#529E78",
            "btn_primary_fg": "#141615",
            "hm_low": "#232724",
            "hm_high": "#529E78",
        }
    return {
        "bg": "#F7F6F2",
        "surface": "#FFFFFF",
        "muted_bg": "#EFECE6",
        "border": "#E2DDD3",
        "border_strong": "#CDC6B9",
        "ink": "#1F2421",
        "muted": "#666B65",
        "grid": "rgba(102, 107, 101, 0.18)",
        "tab_active": "#1F2421",
        "ts": STORE_COLORS["Sarkop Tanjung Satu"],
        "jtn": STORE_COLORS["Sarkop Jatinangor"],
        "dim_bar": "#D7D2C7",
        "primary_bar": "#2D5A44",
        "btn_primary_fg": "#FFFFFF",
        "hm_low": "#ECE9E1",
        "hm_high": "#2D5A44",
    }


def inject_theme_css(dark: bool) -> None:
    t = theme_tokens(dark)
    st.markdown(
        f"""
        <style>
        @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap');
        :root, html, body, .stApp {{
            color-scheme: {"dark" if dark else "light"} !important;
            --primary-color: {t["ts"]};
            --background-color: {t["bg"]};
            --secondary-background-color: {t["surface"]};
            --text-color: {t["ink"]};
            background-color: {t["bg"]};
            color: {t["ink"]};
            font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
            font-variant-numeric: tabular-nums;
        }}
        [data-testid="stHeader"] {{
            background: transparent !important;
        }}
        [data-testid="stSidebar"],
        [data-testid="collapsedControl"] {{
            display: none !important;
        }}
        .block-container {{
            padding-top: 1.5rem;
            padding-bottom: 2.5rem;
            max-width: 1260px;
        }}
        .stApp p, .stApp li, .stApp label, .stApp h1, .stApp h2, .stApp h3 {{
            color: {t["ink"]};
        }}
        .stApp [data-testid="stCaptionContainer"] p {{
            color: {t["muted"]} !important;
        }}
        [data-testid="stForm"] {{
            background-color: {t["surface"]} !important;
            border: 1px solid {t["border"]} !important;
            border-radius: 12px !important;
            padding: 18px 20px !important;
        }}
        [data-testid="stTextInput"] [data-baseweb="input"],
        [data-testid="stTextInput"] [data-baseweb="base-input"],
        [data-testid="stDateInput"] [data-baseweb="input"],
        [data-testid="stDateInput"] [data-baseweb="base-input"],
        [data-testid="stSelectbox"] [data-baseweb="select"] > div {{
            background-color: {t["surface"]} !important;
            border: 1px solid {t["border"]} !important;
            color: {t["ink"]} !important;
            border-radius: 8px !important;
        }}
        [data-testid="stTextInput"] [data-baseweb="input"] [data-baseweb="base-input"],
        [data-testid="stDateInput"] [data-baseweb="input"] [data-baseweb="base-input"] {{
            border: 0 !important;
        }}
        [data-testid="stTextInput"] input,
        [data-testid="stDateInput"] input,
        [data-testid="stSelectbox"] [data-baseweb="select"] input,
        [data-testid="stSelectbox"] [data-baseweb="select"] span,
        [data-testid="stSelectbox"] [data-baseweb="select"] div {{
            background-color: transparent !important;
            color: {t["ink"]} !important;
            -webkit-text-fill-color: {t["ink"]} !important;
            caret-color: {t["ink"]} !important;
        }}
        [data-testid="stTextInput"] input::placeholder,
        [data-testid="stDateInput"] input::placeholder {{
            color: {t["muted"]} !important;
            -webkit-text-fill-color: {t["muted"]} !important;
            opacity: 1 !important;
        }}
        [data-testid="stTextInput"] button,
        [data-testid="stSelectbox"] svg,
        [data-testid="stDateInput"] svg {{
            background-color: transparent !important;
            color: {t["muted"]} !important;
            fill: {t["muted"]} !important;
        }}
        [data-baseweb="popover"],
        [data-baseweb="popover"] > div,
        [data-baseweb="menu"],
        [role="listbox"],
        [data-baseweb="calendar"] {{
            background-color: {t["surface"]} !important;
            color: {t["ink"]} !important;
            border: 1px solid {t["border"]} !important;
            border-radius: 8px !important;
        }}
        [data-baseweb="calendar"] *,
        [role="listbox"] [role="option"] {{
            color: {t["ink"]} !important;
        }}
        [role="listbox"] [role="option"]:hover,
        [role="listbox"] [aria-selected="true"],
        [data-baseweb="calendar"] [aria-selected="true"] {{
            background-color: {t["muted_bg"]} !important;
            color: {t["ink"]} !important;
        }}
        [data-testid="stTabs"] [role="tablist"] {{
            gap: 18px;
            border-bottom: 1px solid {t["border"]};
            margin-bottom: 16px;
        }}
        [data-testid="stTabs"] button[role="tab"] {{
            border: 0;
            border-bottom: 2px solid transparent;
            border-radius: 0;
            padding: 8px 2px 10px 2px;
            font-weight: 600;
            color: {t["muted"]};
            background: transparent;
        }}
        [data-testid="stTabs"] button[role="tab"][aria-selected="true"] {{
            color: {t["ink"]};
            border-bottom-color: {t["tab_active"]};
        }}
        [data-testid="stTabs"] button[role="tab"][aria-selected="true"] p {{
            color: {t["ink"]};
        }}
        [data-testid="stTabs"] [data-baseweb="tab-highlight"] {{
            display: none;
        }}
        .stButton > button, .stFormSubmitButton > button {{
            border-radius: 8px;
            border: 1px solid {t["border"]};
            background: {t["surface"]};
            color: {t["ink"]};
            font-weight: 600;
            font-size: 13px;
        }}
        .stButton > button:hover {{
            background: {t["muted_bg"]};
            border-color: {t["border_strong"]};
        }}
        .stButton > button[kind="primary"], .stFormSubmitButton > button[kind="primary"] {{
            background: {t["ts"]};
            color: {t["btn_primary_fg"]};
            border-color: {t["ts"]};
        }}
        .stButton > button[kind="primary"] p, .stFormSubmitButton > button[kind="primary"] p {{
            color: {t["btn_primary_fg"]} !important;
        }}
        .sk-title-text {{
            font-size: 22px;
            font-weight: 700;
            letter-spacing: -0.02em;
            color: {t["ink"]};
            line-height: 1.2;
        }}
        .sk-meta-line {{
            margin-top: 5px;
            font-size: 12.5px;
            color: {t["muted"]};
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 8px;
        }}
        .sk-status-dot {{
            width: 6px;
            height: 6px;
            border-radius: 50%;
            background: {t["ts"]};
            display: inline-block;
        }}
        .sk-meta-link {{
            color: {t["ink"]};
            text-decoration: underline;
            text-underline-offset: 3px;
            text-decoration-color: {t["border_strong"]};
        }}
        .sk-divider {{
            border-top: 1px solid {t["border"]};
            margin: 10px 0 14px 0;
        }}
        .sk-ledger {{
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            background: {t["surface"]};
            border: 1px solid {t["border"]};
            border-radius: 10px;
            margin: 8px 0 16px 0;
            overflow: hidden;
        }}
        .sk-kpi-cell {{
            padding: 13px 16px;
            border-right: 1px solid {t["border"]};
        }}
        .sk-kpi-cell:last-child {{
            border-right: 0;
        }}
        .sk-kpi-label {{
            font-size: 12px;
            font-weight: 500;
            color: {t["muted"]};
            margin-bottom: 5px;
        }}
        .sk-kpi-value {{
            font-size: 21px;
            font-weight: 700;
            letter-spacing: -0.02em;
            color: {t["ink"]};
            line-height: 1.15;
            margin-bottom: 3px;
        }}
        .sk-kpi-note {{
            font-size: 11.5px;
            color: {t["muted"]};
        }}
        .sk-store-head {{
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px;
            padding-bottom: 10px;
            border-bottom: 1px solid {t["border"]};
            margin: 10px 0 14px 0;
        }}
        .sk-store-name {{
            display: inline-flex;
            align-items: center;
            gap: 8px;
            font-size: 15px;
            font-weight: 700;
            color: {t["ink"]};
        }}
        .sk-store-dot {{
            width: 8px;
            height: 8px;
            border-radius: 50%;
            display: inline-block;
        }}
        .sk-store-meta {{
            font-size: 12px;
            color: {t["muted"]};
        }}
        .sk-shift-table {{
            width: 100%;
            border-collapse: collapse;
            font-size: 12.5px;
            background: {t["surface"]};
            border: 1px solid {t["border"]};
            border-radius: 10px;
            overflow: hidden;
        }}
        .sk-shift-table th {{
            text-align: left;
            font-size: 11px;
            font-weight: 600;
            color: {t["muted"]};
            padding: 9px 10px;
            border-bottom: 1px solid {t["border"]};
            background: {t["muted_bg"]};
        }}
        .sk-shift-table th.r, .sk-shift-table td.r {{
            text-align: right;
        }}
        .sk-shift-table td {{
            padding: 9px 10px;
            border-bottom: 1px solid {t["border"]};
            vertical-align: middle;
            color: {t["ink"]};
        }}
        .sk-shift-table tr:last-child td {{
            border-bottom: 0;
        }}
        .sk-shift-table tr.is-selected {{
            background: {t["muted_bg"]};
        }}
        .sk-shift-table tr.is-dimmed {{
            opacity: 0.45;
        }}
        .sk-shift-tag {{
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-weight: 600;
        }}
        .sk-shift-swatch {{
            width: 8px;
            height: 8px;
            border-radius: 2px;
            display: inline-block;
        }}
        .sk-mono-sub {{
            font-family: 'JetBrains Mono', monospace;
            font-size: 11px;
            color: {t["muted"]};
            padding-left: 14px;
        }}
        .sk-peak-pill {{
            font-family: 'JetBrains Mono', monospace;
            font-weight: 600;
            font-size: 12px;
        }}
        .sk-gantt-wrap {{
            background: {t["surface"]};
            border: 1px solid {t["border"]};
            border-radius: 10px;
            padding: 10px 12px;
            margin-top: 12px;
        }}
        .sk-subpanel-lbl {{
            font-size: 11.5px;
            font-weight: 600;
            color: {t["muted"]};
            margin-bottom: 8px;
        }}
        .sk-gantt-row {{
            display: grid;
            grid-template-columns: repeat(24, minmax(0, 1fr));
            gap: 2px;
            margin-bottom: 4px;
        }}
        .sk-gantt-row:last-child {{
            margin-bottom: 0;
        }}
        .sk-gantt-pill {{
            height: 19px;
            border-radius: 4px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 0 7px;
            font-size: 10.5px;
            font-weight: 600;
            border: 1px solid transparent;
            white-space: nowrap;
            overflow: hidden;
        }}
        .sk-gantt-pill.dimmed {{
            opacity: 0.35;
        }}
        .sk-login-card {{
            background: {t["surface"]};
            border: 1px solid {t["border"]};
            border-radius: 12px;
            padding: 20px 22px 16px 22px;
            margin-bottom: 12px;
        }}
        @media (max-width: 900px) {{
            .sk-ledger {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
        }}
        </style>
        """,
        unsafe_allow_html=True,
    )


def style_chart(chart: alt.Chart, dark: bool) -> alt.Chart:
    t = theme_tokens(dark)
    return (
        chart.configure(background="transparent")
        .configure_view(stroke=None)
        .configure_axis(
            labelColor=t["muted"],
            titleColor=t["ink"],
            gridColor=t["grid"],
            domainColor=t["border_strong"],
            tickColor=t["border_strong"],
        )
        .configure_legend(labelColor=t["ink"], titleColor=t["muted"])
    )


def rp(x) -> str:
    return "Rp " + f"{x:,.0f}".replace(",", ".")


def rp_short(x) -> str:
    for lim, suf in ((1e9, " M"), (1e6, " jt"), (1e3, " rb")):
        if abs(x) >= lim:
            return "Rp " + f"{x / lim:,.1f}".replace(".", ",") + suf
    return rp(x)


def num(x, d=0) -> str:
    return f"{x:,.{d}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def store_scale(stores, dark: bool):
    palette = STORE_COLORS_DARK if dark else STORE_COLORS
    fallback = "#9A9E97" if dark else "#666B65"
    return alt.Scale(domain=stores, range=[palette.get(s, fallback) for s in stores])


# ------------------------------------------------------------------ auth
def login_page():
    inject_theme_css(is_dark_theme())
    st.markdown("<div style='height:5vh'></div>", unsafe_allow_html=True)
    _, mid, _ = st.columns([1, 1.15, 1])
    with mid:
        st.markdown(
            "<div class='sk-login-card'>"
            "<div class='sk-title-text'>Dashboard Penjualan Sarkop</div>"
            "<div class='sk-meta-line'>Masuk dengan akun Supabase untuk melihat data real-time.</div>"
            "</div>",
            unsafe_allow_html=True,
        )
        with st.form("login"):
            email = st.text_input("Email")
            password = st.text_input("Kata sandi", type="password")
            ok = st.form_submit_button("Masuk", use_container_width=True, type="primary")
        if ok:
            if not email or not password:
                st.error("Isi email dan kata sandi.")
                return
            try:
                st.session_state.auth = sb.sign_in(email.strip(), password)
                st.rerun()
            except sb.AuthError as e:
                st.error(str(e))
            except sb.FetchError as e:
                st.error(f"Konfigurasi server belum lengkap: {e}")


def logout():
    for k in list(st.session_state.keys()):
        del st.session_state[k]


# ------------------------------------------------------------------ data
def push_snapshot(snap: dict) -> str:
    if not config.API_URL or not config.API_PUSH_TOKEN:
        return ""
    try:
        r = requests.post(f"{config.API_URL}/snapshot", json=snap, timeout=30,
                          headers={"X-Push-Token": config.API_PUSH_TOKEN})
        return "ok" if r.ok else f"gagal ({r.status_code})"
    except requests.RequestException:
        return "gagal (tidak terhubung)"


def refresh_data():
    """Ambil data baru (incremental bila sudah ada data), olah ulang, kirim snapshot ke API."""
    ss = st.session_state
    ss.auth = sb.ensure_fresh(ss.auth)
    raw = ss.get("raw")
    initial = raw is None
    if initial and config.RAW_FILE.exists():
        try:
            loaded = pipeline.load_raw()
            if not loaded.empty:
                raw = loaded
        except Exception:
            raw = None
    since = pipeline.max_cursor(raw)
    bar = st.progress(0, text="Mengambil data penjualan...") if initial and since is None else None
    progress = (
        (lambda n: bar.progress(min(0.95, n / (n + 20_000)), text=f"Mengambil data penjualan... {n:,} baris"))
        if bar is not None else None
    )
    try:
        try:
            rows = sb.fetch_rows(ss.auth["access_token"], since=since, progress=progress)
        except sb.AuthError:
            ss.auth = sb.refresh(ss.auth["refresh_token"])
            rows = sb.fetch_rows(ss.auth["access_token"], since=since, progress=progress)
    finally:
        if bar is not None:
            bar.empty()
    if initial or rows:
        if rows:
            ss.raw = pipeline.merge_raw(raw, pipeline.rows_to_frame(rows))
        elif raw is not None:
            ss.raw = raw
        else:
            ss.raw = pipeline.rows_to_frame([])
        if (rows or not config.RAW_FILE.exists()) and not ss.raw.empty:
            try:
                pipeline.save_raw(ss.raw)
            except OSError:
                pass
        tables = pipeline.run(ss.raw)
        ss.snap = snapshot.build(tables)
        ss.push_status = push_snapshot(ss.snap)
    ss.last_refresh = time.time()


@st.fragment(run_every=f"{config.REFRESH_SECONDS}s")
def auto_refresh_timer():
    """Memicu muat ulang halaman saat data sudah waktunya diperbarui."""
    if time.time() - st.session_state.get("last_refresh", 0) >= config.REFRESH_SECONDS:
        st.rerun(scope="app")


# ------------------------------------------------------------------ bagian konten
def section_rush(snap, store, start, end, stores, dark: bool):
    st.subheader("Kapan rush hour terjadi di tiap shift?")
    st.caption(
        "Tabel ringkasan shift dan jadwal tumpang tindih ditampilkan di kiri; grafik beban per jam "
        "(06:00 → 05:59) serta heatmap hari × jam di kanan."
    )
    data = metrics.rush_hour(snap, store, start, end)
    if not data["hourly_24"]:
        st.info("Tidak ada data pada rentang ini.")
        return

    picked_shift = st.radio(
        "Sorot jam kerja shift",
        ["Semua (24 jam)", *SHIFT_NAMES],
        horizontal=True,
        key="rush_shift_pick",
    )

    t = theme_tokens(dark)
    mode_key = "dark" if dark else "light"
    spal = SHIFT_PALETTE[mode_key]
    scol = SHIFT_COLORS_DARK if dark else SHIFT_COLORS
    store_pal = STORE_COLORS_DARK if dark else STORE_COLORS

    h24 = pd.DataFrame(data["hourly_24"])
    h24["jam"] = h24["hour"].map(lambda h: f"{h:02d}")
    peaks = pd.DataFrame(data["peaks"])
    hm_df = pd.DataFrame(data["heatmap"])
    active_hours = set(shift_hours(picked_shift)) if picked_shift != "Semua (24 jam)" else None

    for s in [x for x in stores if x in set(h24["store"])]:
        s_rows = h24[h24["store"] == s].copy()
        s_peaks = peaks[peaks["store"] == s]
        dot_color = store_pal.get(s, t["primary_bar"])
        active_days = len({
            r["date"] for r in snap["hourly"]
            if r["store"] == s and (not start or r["date"] >= start) and (not end or r["date"] <= end)
        })
        st.markdown(
            f"<div class='sk-store-head'>"
            f"<span class='sk-store-name'><span class='sk-store-dot' style='background:{dot_color}'></span>{html.escape(s)}</span>"
            f"<span class='sk-store-meta'>Rata-rata dari {active_days} hari buka</span>"
            f"</div>",
            unsafe_allow_html=True,
        )

        left, right = st.columns([0.95, 1.25], gap="large")
        with left:
            # Tabel ringkas 5 shift
            rows_html = []
            for sh in SHIFTS:
                name = sh["name"]
                sub = s_peaks[s_peaks["shift"] == name]
                if sub.empty:
                    continue
                p = sub.iloc[0]
                accent, _, _ = spal[name]
                cls = "is-selected" if picked_shift == name else ("is-dimmed" if picked_shift != "Semua (24 jam)" else "")
                rows_html.append(
                    f"<tr class='{cls}'>"
                    f"<td><div class='sk-shift-tag'><span class='sk-shift-swatch' style='background:{accent}'></span>{name}</div>"
                    f"<div class='sk-mono-sub'>{sh['range']}</div></td>"
                    f"<td class='r'><span class='sk-peak-pill'>{int(p.peak_hour):02d}:00</span></td>"
                    f"<td class='r'>{num(p.avg_orders_at_peak, 1)}/jam</td>"
                    f"<td class='r'><strong>{num(p.shift_avg_orders_per_day, 1)}</strong>"
                    f"<div style='font-size:11px;color:{t['muted']}'>{rp_short(p.shift_avg_revenue_per_day)}</div></td>"
                    f"</tr>"
                )
            st.markdown(
                "<table class='sk-shift-table'>"
                "<thead><tr><th>Shift</th><th class='r'>Puncak</th><th class='r'>Di puncak</th><th class='r'>Total/hari</th></tr></thead>"
                f"<tbody>{''.join(rows_html)}</tbody></table>",
                unsafe_allow_html=True,
            )

            # Jadwal tumpang tindih 5 shift
            gantt_rows = []
            for sh in SHIFTS:
                name = sh["name"]
                c_start, c_end = GANTT_SPANS[name]
                accent, badge_bg, badge_fg = spal[name]
                is_sel = picked_shift == name
                dim_cls = "dimmed" if (picked_shift != "Semua (24 jam)" and not is_sel) else ""
                b_col = accent if is_sel else "transparent"
                gantt_rows.append(
                    f"<div class='sk-gantt-row'>"
                    f"<div class='sk-gantt-pill {dim_cls}' style='grid-column:{c_start} / {c_end};background:{badge_bg};"
                    f"color:{badge_fg};border-color:{b_col}'>"
                    f"<span>{name}</span><span>{sh['range']}</span></div></div>"
                )
            st.markdown(
                f"<div class='sk-gantt-wrap'>"
                f"<div class='sk-subpanel-lbl'>Jadwal tumpang tindih 5 shift (06:00 → 05:59)</div>"
                f"{''.join(gantt_rows)}</div>",
                unsafe_allow_html=True,
            )

        with right:
            if active_hours is None:
                s_rows["bar_color"] = dot_color
                s_rows["bar_opacity"] = 0.86
            else:
                hi = scol[picked_shift]
                s_rows["bar_color"] = s_rows["hour"].map(lambda h: hi if h in active_hours else t["dim_bar"])
                s_rows["bar_opacity"] = s_rows["hour"].map(lambda h: 0.94 if h in active_hours else 0.28)

            chart = alt.Chart(s_rows).mark_bar(cornerRadiusTopLeft=2, cornerRadiusTopRight=2).encode(
                x=alt.X("jam:N", sort=HOUR_LABELS, title="Jam (siklus 06:00 → 05:59)"),
                y=alt.Y("avg_orders:Q", title="Rata-rata pesanan / jam"),
                color=alt.Color("bar_color:N", scale=None, legend=None),
                opacity=alt.Opacity("bar_opacity:Q", scale=None, legend=None),
                tooltip=[
                    alt.Tooltip("hour_label:N", title="Jam"),
                    alt.Tooltip("shifts_label:N", title="Shift aktif"),
                    alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                    alt.Tooltip("avg_revenue:Q", title="Rata-rata omzet", format=",.0f"),
                ],
            ).properties(height=210)
            st.altair_chart(style_chart(chart, dark), use_container_width=True)

            # Heatmap cabang terkait (atau gabungan filter) tepat di bawah grafik batang
            hm_store = metrics.rush_hour(snap, s, start, end)["heatmap"]
            hm = pd.DataFrame(hm_store) if hm_store else hm_df
            hm["jam"] = hm["hour"].map(lambda h: f"{h:02d}")
            hm_chart = alt.Chart(hm).mark_rect(cornerRadius=2).encode(
                x=alt.X("jam:N", sort=HOUR_LABELS, title="Pola ramai per hari & jam"),
                y=alt.Y("day:N", sort=DAYS_ID, title=None),
                color=alt.Color(
                    "avg_orders:Q",
                    title="Pesanan/jam",
                    scale=alt.Scale(range=[t["hm_low"], t["hm_high"]]),
                ),
                tooltip=[
                    alt.Tooltip("day:N", title="Hari"),
                    alt.Tooltip("jam:N", title="Jam"),
                    alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                ],
            ).properties(height=180)
            st.altair_chart(style_chart(hm_chart, dark), use_container_width=True)


def section_trend(snap, store, start, end, stores, dark: bool):
    st.subheader("Bagaimana tren omzet harian & mingguan?")
    period = st.radio("Tampilkan per", ["Hari", "Minggu"], horizontal=True, key="trend_period")
    df = pd.DataFrame(metrics.daily_sales(snap, store, start, end, "week" if period == "Minggu" else "day"))
    if df.empty:
        st.info("Tidak ada data pada rentang ini.")
        return
    df["date"] = pd.to_datetime(df["date"])
    base = alt.Chart(df).encode(
        x=alt.X("date:T", title=None),
        color=alt.Color("store:N", title="Cabang", scale=store_scale(stores, dark), legend=alt.Legend(orient="top")),
        tooltip=[alt.Tooltip("date:T", title="Tanggal" if period == "Hari" else "Minggu mulai"),
                 alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"),
                 alt.Tooltip("orders:Q", title="Pesanan")])
    single_point = bool(period == "Minggu" or df.groupby("store")["date"].count().min() <= 1)
    chart = base.mark_line(point=single_point, strokeWidth=2.3).encode(y=alt.Y("revenue:Q", title="Omzet (Rp)"))
    st.altair_chart(style_chart(chart, dark), use_container_width=True)
    best = df.loc[df["revenue"].idxmax()]
    st.caption(f"Omzet tertinggi: **{rp(best.revenue)}** di {best.store} "
               f"({'tanggal' if period == 'Hari' else 'minggu mulai'} {best.date:%d %b %Y}).")


def section_stores(snap, store, start, end, stores, dark: bool):
    st.subheader("Cabang & hari apa yang paling ramai?")
    data = metrics.stores(snap, store, start, end)
    if not data["summary"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    summ = pd.DataFrame(data["summary"])
    left, right = st.columns([1.15, 1], gap="large")
    with left:
        table = pd.DataFrame({
            "Cabang": summ["store"], "Omzet": summ["revenue"].map(rp), "Pesanan": summ["orders"].map(num),
            "Omzet/hari": summ["avg_daily_revenue"].map(rp),
            "Pesanan/hari": summ["avg_daily_orders"].map(lambda x: num(x, 1)),
            "Rata-rata belanja": summ["avg_order_value"].map(rp), "Hari tersibuk": summ["busiest_day"]})
        st.dataframe(table, hide_index=True, use_container_width=True)
    with right:
        wd = pd.DataFrame(data["by_weekday"])
        chart = alt.Chart(wd).mark_bar(cornerRadiusTopLeft=2, cornerRadiusTopRight=2).encode(
            x=alt.X("day:N", sort=DAYS_ID, title=None),
            xOffset="store:N",
            y=alt.Y("avg_orders:Q", title="Rata-rata pesanan per hari"),
            color=alt.Color("store:N", title="Cabang", scale=store_scale(stores, dark), legend=alt.Legend(orient="top")),
            tooltip=[alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("day:N", title="Hari"),
                     alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                     alt.Tooltip("avg_revenue:Q", title="Rata-rata omzet", format=",.0f")]).properties(height=280)
        st.altair_chart(style_chart(chart, dark), use_container_width=True)


def section_menu(snap, store, start, end, dark: bool):
    st.subheader("Menu apa yang paling laku & mana yang jarang laku?")
    data = metrics.top_menu(snap, store, start, end, limit=10)
    if not data["top"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    t = theme_tokens(dark)
    left, right = st.columns([3, 2], gap="large")
    with left:
        st.markdown("**10 menu terlaris** (porsi terjual)")
        top = pd.DataFrame(data["top"])
        chart = alt.Chart(top).mark_bar(color=t["primary_bar"], cornerRadiusTopRight=3, cornerRadiusBottomRight=3).encode(
            x=alt.X("qty:Q", title="Porsi terjual"), y=alt.Y("item:N", sort="-x", title=None),
            tooltip=[alt.Tooltip("item:N", title="Menu"), alt.Tooltip("qty:Q", title="Porsi", format=",.0f"),
                     alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"),
                     alt.Tooltip("revenue_share_pct:Q", title="% omzet", format=".1f")]).properties(height=340)
        st.altair_chart(style_chart(chart, dark), use_container_width=True)
    with right:
        st.markdown("**10 menu paling jarang laku**")
        least = pd.DataFrame(data["least"])
        st.dataframe(pd.DataFrame({"Menu": least["item"], "Porsi": least["qty"].map(num),
                                   "Omzet": least["revenue"].map(rp)}),
                     hide_index=True, use_container_width=True, height=340)
    st.caption(f"Total {num(data['total_menu_sold'])} menu berbeda terjual pada periode ini.")


def section_pairs(snap, store):
    st.subheader("Menu apa yang sering dibeli bersamaan?")
    st.caption("Dihitung dari seluruh riwayat transaksi. Cocok untuk ide paket hemat.")
    pairs = pd.DataFrame(metrics.menu_pairs(snap, store, limit=10))
    if pairs.empty:
        st.info("Belum ada pasangan menu yang cukup sering dibeli bersama.")
        return
    pairs["Pasangan menu"] = pairs["item_a"] + " + " + pairs["item_b"]
    pairs["Keterangan"] = [f"{r.pct_of_item_a:.0f}% pembeli {r.item_a} juga membeli {r.item_b}"
                           if r.pct_of_item_a >= r.pct_of_item_b else
                           f"{r.pct_of_item_b:.0f}% pembeli {r.item_b} juga membeli {r.item_a}"
                           for r in pairs.itertuples()]
    cols = ["Pasangan menu", "orders_together", "Keterangan"] + (["store"] if store is None else [])
    st.dataframe(pairs[cols].rename(columns={"orders_together": "Dibeli bersama (kali)", "store": "Cabang"}),
                 hide_index=True, use_container_width=True)


# ------------------------------------------------------------------ halaman utama
def dashboard():
    ss = st.session_state
    inject_theme_css(is_dark_theme())

    try:
        if "snap" not in ss:
            with st.spinner("Mengambil data penjualan…"):
                refresh_data()
        elif time.time() - ss.get("last_refresh", 0) >= config.REFRESH_SECONDS:
            refresh_data()
    except sb.AuthError as e:
        logout()
        st.warning(f"{e}")
        st.button("Login ulang")
        return
    except sb.FetchError as e:
        if "snap" not in ss:
            st.error(f"Data belum bisa diambil. {e}")
            return
        st.toast("Gagal memperbarui data, menampilkan data terakhir.")
    auto_refresh_timer()

    snap = ss.snap
    meta = snap["meta"]
    stores = meta["stores"]
    has_dates = bool(meta.get("data_from") and meta.get("data_to"))

    # Bar header + kontrol atas (pengganti sidebar)
    upd = datetime.fromtimestamp(ss.last_refresh, WIB).strftime("%d %b %Y, %H.%M")
    api_link = (
        f"<span>·</span><a class='sk-meta-link' href='{html.escape(config.API_URL)}/docs' target='_blank'>Dokumentasi API</a>"
        if config.API_URL else ""
    )
    push_note = (
        f"<span>·</span><span>API: {html.escape(ss['push_status'])}</span>"
        if ss.get("push_status") and ss["push_status"] != "ok" else ""
    )
    user_email = html.escape(ss.auth.get("email", ""))

    h_left, h_refresh, h_logout = st.columns([4.5, 0.7, 0.6], vertical_alignment="bottom")
    with h_left:
        st.markdown(
            f"<div class='sk-title-text'>Dashboard Penjualan Sarkop</div>"
            f"<div class='sk-meta-line'>"
            f"<span><span class='sk-status-dot'></span> Diperbarui {upd} WIB · otomatis tiap {config.REFRESH_SECONDS // 60} menit</span>"
            f"<span>·</span><span>{user_email}</span>{api_link}{push_note}</div>",
            unsafe_allow_html=True,
        )
    with h_refresh:
        if st.button("Perbarui", use_container_width=True):
            ss.last_refresh = 0
            st.rerun()
    with h_logout:
        if st.button("Keluar", use_container_width=True):
            logout()
            st.rerun()

    dark = is_dark_theme()

    if not has_dates:
        st.info("Belum ada data penjualan yang tersedia.")
        return

    f_store, f_date, _ = st.columns([1.2, 1.2, 2.2])
    with f_store:
        store_pick = st.selectbox("Cabang", [ALL] + stores)
    with f_date:
        dmin, dmax = date.fromisoformat(meta["data_from"]), date.fromisoformat(meta["data_to"])
        rng = st.date_input("Rentang tanggal", value=(dmin, dmax), min_value=dmin, max_value=dmax, format="DD/MM/YYYY")

    store = None if store_pick == ALL else store_pick
    if isinstance(rng, (tuple, list)):
        if len(rng) == 2:
            start, end = min(rng[0], rng[1]), max(rng[0], rng[1])
        elif len(rng) == 1:
            start = end = rng[0]
        else:
            start, end = dmin, dmax
    elif isinstance(rng, date):
        start = end = rng
    else:
        start, end = dmin, dmax
    start = max(dmin, min(dmax, start)).isoformat()
    end = max(dmin, min(dmax, end)).isoformat()
    shown = stores if store is None else [store]

    k = metrics.kpi(snap, store, start, end)
    st.markdown(
        f"<div class='sk-ledger'>"
        f"<div class='sk-kpi-cell'><div class='sk-kpi-label'>Total omzet</div>"
        f"<div class='sk-kpi-value'>{rp_short(k['revenue'])}</div>"
        f"<div class='sk-kpi-note'>{rp(k['revenue'])}</div></div>"
        f"<div class='sk-kpi-cell'><div class='sk-kpi-label'>Jumlah pesanan</div>"
        f"<div class='sk-kpi-value'>{num(k['orders'])}</div>"
        f"<div class='sk-kpi-note'>Dari {num(k['active_days'])} hari buka</div></div>"
        f"<div class='sk-kpi-cell'><div class='sk-kpi-label'>Rata-rata belanja</div>"
        f"<div class='sk-kpi-value'>{rp(k['avg_order_value'])}</div>"
        f"<div class='sk-kpi-note'>Nilai rata-rata per struk</div></div>"
        f"<div class='sk-kpi-cell'><div class='sk-kpi-label'>Rata-rata pesanan/hari</div>"
        f"<div class='sk-kpi-value'>{num(k['avg_daily_orders'], 1)}</div>"
        f"<div class='sk-kpi-note'>{rp_short(k['avg_daily_revenue'])} / hari</div></div>"
        f"</div>",
        unsafe_allow_html=True,
    )

    tabs = st.tabs(["Rush Hour & Shift", "Tren Omzet", "Perbandingan Cabang", "Menu Terlaris", "Pasangan Menu"])
    with tabs[0]:
        section_rush(snap, store, start, end, shown, dark)
    with tabs[1]:
        section_trend(snap, store, start, end, shown, dark)
    with tabs[2]:
        section_stores(snap, store, start, end, shown, dark)
    with tabs[3]:
        section_menu(snap, store, start, end, dark)
    with tabs[4]:
        section_pairs(snap, store)


if "auth" not in st.session_state:
    login_page()
else:
    dashboard()
