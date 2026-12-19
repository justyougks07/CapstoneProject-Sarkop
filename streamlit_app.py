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
from sarkop.chatbot import OwnerChatService, Previous  # noqa: E402
from sarkop.constants import (  # noqa: E402
    DAYS_ID,
    HOUR_CYCLE,
    SHIFT_COLORS,
    SHIFT_COLORS_DARK,
    SHIFT_NAMES,
    SHIFTS,
    shift_hours,
)
from sarkop.ui import (  # noqa: E402
    BRAND,
    BRAND_SOFT,
    LOGO_FILE,
    bar_list,
    brand_html,
    card,
    inject_theme_css,
    is_dark_theme,
    kpi_card,
    num,
    rp,
    rp_short,
    store_colors,
    store_scale,
    style_chart,
    theme_tokens,
)

st.set_page_config(
    page_title="Dashboard Penjualan Sarkop",
    page_icon=str(LOGO_FILE) if LOGO_FILE.exists() else None,
    layout="wide",
    initial_sidebar_state="auto",
)

WIB = timezone(timedelta(hours=7))
ALL = "Semua cabang"
HOUR_LABELS = [f"{h:02d}" for h in HOUR_CYCLE]
PAGES = {
    "Ringkasan": ":material/dashboard:",
    "Rush Hour & Shift": ":material/schedule:",
    "Tren Omzet": ":material/trending_up:",
    "Perbandingan Cabang": ":material/storefront:",
    "Menu Terlaris": ":material/restaurant_menu:",
    "Pasangan Menu": ":material/link:",
    "Asisten AI": ":material/smart_toy:",
}
PERIODS = {"7 hari": 7, "30 hari": 30, "Semua": None, "Kustom": None}
# Label sumbu omzet: 1500000 -> 1,5 jt
AXIS_RP = ("datum.value >= 1e6 ? replace(format(datum.value / 1e6, '~g'), '.', ',') + ' jt' : "
           "datum.value >= 1e3 ? format(datum.value / 1e3, '~g') + ' rb' : datum.value")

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


# ------------------------------------------------------------------ auth
def login_page():
    inject_theme_css(is_dark_theme())
    st.markdown("<div style='height:5vh'></div>", unsafe_allow_html=True)
    _, mid, _ = st.columns([1, 1.15, 1])
    with mid:
        st.markdown(
            brand_html()
            + "<div class='sk-title-text'>Dashboard Penjualan</div>"
            "<div class='sk-meta-line' style='margin-bottom:6px'>Masuk dengan akun Supabase untuk melihat data real-time.</div>",
            unsafe_allow_html=True,
        )
        with st.form("login"):
            email = st.text_input("Email")
            password = st.text_input("Kata sandi", type="password")
            ok = st.form_submit_button("Masuk", width="stretch", type="primary")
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


# ------------------------------------------------------------------ data & cache
@st.cache_resource
def _historical_cache() -> dict:
    """Cache lintas sesi di server untuk data historis (sebelum hari ini WIB)."""
    return {"date": None, "df": None}


@st.cache_resource
def get_chatbot() -> OwnerChatService | None:
    """Muat model intent & basis pengetahuan chatbot sekali per server."""
    return OwnerChatService.create()


def _today_wib() -> str:
    return datetime.now(WIB).date().isoformat()


def _split_by_date(df: pd.DataFrame | None, today_str: str) -> tuple[pd.DataFrame | None, pd.DataFrame | None]:
    """Pisahkan DataFrame mentah menjadi (historis < today_str, hari ini >= today_str)."""
    if df is None or df.empty:
        return None, None
    bdate = df["business_date"].astype(str).str.slice(0, 10)
    hist = df[bdate < today_str].reset_index(drop=True)
    today = df[bdate >= today_str].reset_index(drop=True)
    return (hist if not hist.empty else None), (today if not today.empty else None)


def _fetch_with_refresh(ss, **kwargs) -> list[dict]:
    try:
        return sb.fetch_rows(ss.auth["access_token"], **kwargs)
    except sb.AuthError:
        ss.auth = sb.refresh(ss.auth["refresh_token"])
        return sb.fetch_rows(ss.auth["access_token"], **kwargs)


def _ensure_historical(ss, today_str: str, show_progress: bool = False) -> pd.DataFrame | None:
    """Ambil data historis (< hari ini) sekali per hari dan simpan di cache server."""
    cache = _historical_cache()
    if cache["date"] == today_str and cache["df"] is not None:
        return cache["df"]

    base_hist = cache["df"]
    if base_hist is None and config.RAW_FILE.exists():
        try:
            loaded = pipeline.load_raw()
            if not loaded.empty:
                base_hist, _ = _split_by_date(loaded, today_str)
        except Exception:
            base_hist = None

    since = pipeline.max_cursor(base_hist)
    bar = st.progress(0, text="Mengambil data historis penjualan...") if show_progress and since is None else None
    progress = (
        (lambda n: bar.progress(min(0.95, n / (n + 20_000)), text=f"Mengambil data historis... {n:,} baris"))
        if bar is not None else None
    )
    try:
        rows = _fetch_with_refresh(ss, since=since, date_before=today_str, progress=progress)
    finally:
        if bar is not None:
            bar.empty()

    if rows:
        new_hist = pipeline.rows_to_frame(rows)
        hist = pipeline.merge_raw(base_hist, new_hist)
    else:
        hist = base_hist

    if hist is not None and not hist.empty:
        hist, _ = _split_by_date(hist, today_str)
    cache["date"] = today_str
    cache["df"] = hist
    return hist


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
    """Gunakan cache historis (< hari ini) + ambil pembaruan hari ini saja, lalu bangun snapshot."""
    ss = st.session_state
    ss.auth = sb.ensure_fresh(ss.auth)
    today_str = _today_wib()
    initial = "snap" not in ss

    hist = _ensure_historical(ss, today_str, show_progress=initial)

    today_raw = ss.get("today_raw")
    if today_raw is not None and not today_raw.empty:
        _, today_raw = _split_by_date(today_raw, today_str)
    since_today = pipeline.max_cursor(today_raw)
    today_rows = _fetch_with_refresh(ss, since=since_today, date_from=today_str)

    if today_rows:
        today_raw = pipeline.merge_raw(today_raw, pipeline.rows_to_frame(today_rows))
        ss.today_raw = today_raw

    if initial or today_rows or ss.get("raw_date") != today_str:
        frames = [df for df in (hist, today_raw) if df is not None and not df.empty]
        if frames:
            ss.raw = pipeline.merge_raw(frames[0], frames[1]) if len(frames) == 2 else frames[0].copy()
        else:
            ss.raw = pipeline.rows_to_frame([])
        ss.raw_date = today_str
        if (today_rows or not config.RAW_FILE.exists()) and not ss.raw.empty:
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


# ------------------------------------------------------------------ halaman
def section_rush(snap, store, start, end, stores, dark: bool):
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
    store_pal = store_colors(dark)

    h24 = pd.DataFrame(data["hourly_24"])
    h24["jam"] = h24["hour"].map(lambda h: f"{h:02d}")
    peaks = pd.DataFrame(data["peaks"])
    hm_df = pd.DataFrame(data["heatmap"])
    active_hours = set(shift_hours(picked_shift)) if picked_shift != "Semua (24 jam)" else None

    for i, s in enumerate(x for x in stores if x in set(h24["store"])):
        s_rows = h24[h24["store"] == s].copy()
        s_peaks = peaks[peaks["store"] == s]
        dot_color = store_pal.get(s, t["primary_bar"])
        active_days = len({
            r["date"] for r in snap["hourly"]
            if r["store"] == s and (not start or r["date"] >= start) and (not end or r["date"] <= end)
        })
        with card(f"rush_{i}", s, f"Rata-rata dari {active_days} hari buka"):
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
                st.altair_chart(style_chart(chart, dark), width="stretch")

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
                        scale=alt.Scale(range=[t["hm_low"], t["hm_mid"], t["hm_high"]]),
                    ),
                    tooltip=[
                        alt.Tooltip("day:N", title="Hari"),
                        alt.Tooltip("jam:N", title="Jam"),
                        alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                    ],
                ).properties(height=180)
                st.altair_chart(style_chart(hm_chart, dark), width="stretch")


def revenue_chart(df, stores, dark: bool, date_title: str, height: int = 280):
    """Grafik area + garis omzet per cabang, dengan titik & tooltip saat kursor mendekat."""
    # Putus garis bila ada jeda panjang tanpa data, supaya tidak terlihat seolah ada penjualan.
    df = df.sort_values(["store", "date"])
    jeda = df.groupby("store")["date"].diff().dt.days > (14 if date_title == "Minggu mulai" else 3)
    df = df.assign(segmen=jeda.groupby(df["store"]).cumsum())
    df["tunggal"] = df.groupby(["store", "segmen"])["date"].transform("size") == 1
    hover = alt.selection_point(fields=["date"], nearest=True, on="pointerover", empty=False, clear="pointerout")
    y = alt.Y("revenue:Q", title=None, stack=None, axis=alt.Axis(labelExpr=AXIS_RP, tickCount=5))
    base = alt.Chart(df).encode(
        x=alt.X("date:T", title=None, axis=alt.Axis(format="%d %b", grid=False, tickCount=8)),
        y=y,
        color=alt.Color("store:N", title=None, scale=store_scale(stores, dark), legend=alt.Legend(orient="top")),
    )
    area = base.mark_area(opacity=0.13).encode(detail="segmen:N")
    line = base.mark_line(strokeWidth=2).encode(detail="segmen:N")
    singles = base.transform_filter("datum.tunggal").mark_point(size=45, filled=True)
    points = base.mark_point(size=75, filled=True).encode(
        opacity=alt.condition(hover, alt.value(1), alt.value(0)),
        tooltip=[alt.Tooltip("date:T", title=date_title, format="%d %b %Y"), alt.Tooltip("store:N", title="Cabang"),
                 alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"), alt.Tooltip("orders:Q", title="Pesanan")],
    ).add_params(hover)
    return style_chart((area + line + singles + points).properties(height=height), dark)


def sales_frame(snap, store, start, end, period="day"):
    df = pd.DataFrame(metrics.daily_sales(snap, store, start, end, period))
    if not df.empty:
        df["date"] = pd.to_datetime(df["date"])
    return df


def section_overview(snap, store, start, end, stores, dark: bool):
    df = sales_frame(snap, store, start, end)
    if df.empty:
        st.info("Tidak ada data pada rentang ini.")
        return
    t = theme_tokens(dark)
    pal = store_colors(dark)

    left, right = st.columns([2.1, 1], gap="medium")
    with left, card("ov_trend", "Omzet harian", "Arahkan kursor untuk rincian", stretch=True):
        st.altair_chart(revenue_chart(df, stores, dark, "Tanggal", 300), width="stretch")
    with right, card("ov_share", "Kontribusi cabang", "Porsi omzet", stretch=True):
        summ = pd.DataFrame(metrics.stores(snap, store, start, end)["summary"])
        total = summ["revenue"].sum() or 1
        arc = alt.Chart(summ).mark_arc(innerRadius=54, outerRadius=76, padAngle=0.025, cornerRadius=4).encode(
            theta="revenue:Q",
            color=alt.Color("store:N", scale=store_scale(stores, dark), legend=None),
            tooltip=[alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("revenue:Q", title="Omzet", format=",.0f")])
        label = alt.Chart(pd.DataFrame({"v": [rp_short(total)]})).mark_text(
            fontSize=17, fontWeight="bold", color=t["ink"]).encode(text="v:N")
        st.altair_chart(style_chart((arc + label).properties(height=200), dark), width="stretch")
        st.markdown("".join(
            f"<div class='sk-legend-row'><span class='sk-dot' style='background:{pal.get(r.store, BRAND_SOFT)}'></span>"
            f"<span>{html.escape(r.store)}</span><span>{rp_short(r.revenue)} · {num(r.revenue / total * 100, 1)}%</span></div>"
            for r in summ.itertuples()), unsafe_allow_html=True)

    c_hour, c_menu, c_pay = st.columns([1.4, 1, 1], gap="medium")
    with c_hour, card("ov_hours", "Jam tersibuk", "Rata-rata pesanan per jam", stretch=True):
        h = pd.DataFrame(metrics.rush_hour(snap, store, start, end)["hourly_24"])
        h = h.groupby("hour", as_index=False)["avg_orders"].sum()
        h["jam"] = h["hour"].map(lambda x: f"{x:02d}")
        top3 = set(h.nlargest(3, "avg_orders")["hour"])
        h["warna"] = h["hour"].map(lambda x: BRAND if x in top3 else BRAND_SOFT)
        bars = alt.Chart(h).mark_bar(cornerRadiusTopLeft=3, cornerRadiusTopRight=3).encode(
            x=alt.X("jam:N", sort=HOUR_LABELS, title=None, axis=alt.Axis(labelAngle=0, labelOverlap=True)),
            y=alt.Y("avg_orders:Q", title=None, axis=alt.Axis(tickCount=4)),
            color=alt.Color("warna:N", scale=None),
            tooltip=[alt.Tooltip("jam:N", title="Jam"),
                     alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f")],
        ).properties(height=232)
        st.altair_chart(style_chart(bars, dark), width="stretch")
    with c_menu, card("ov_menu", "5 menu terlaris", "Porsi terjual", stretch=True):
        top = metrics.top_menu(snap, store, start, end, limit=5)["top"]
        st.markdown(bar_list([(m["item"], num(m["qty"]), m["qty"]) for m in top]), unsafe_allow_html=True)
    with c_pay, card("ov_pay", "Metode pembayaran", "Porsi pesanan", stretch=True):
        pays = metrics.payments(snap, store, start, end)[:5]
        st.markdown(bar_list([(p["payment_type"], f"{num(p['pct_orders'], 1)}%", p["orders"]) for p in pays]),
                    unsafe_allow_html=True)


def section_trend(snap, store, start, end, stores, dark: bool):
    period = st.segmented_control("Tampilkan per", ["Hari", "Minggu"], default="Hari", key="trend_period") or "Hari"
    df = sales_frame(snap, store, start, end, "week" if period == "Minggu" else "day")
    if df.empty:
        st.info("Tidak ada data pada rentang ini.")
        return
    best = df.loc[df["revenue"].idxmax()]
    unit = "tanggal" if period == "Hari" else "minggu mulai"
    with card("trend", "Tren omzet harian" if period == "Hari" else "Tren omzet mingguan",
              f"Tertinggi {rp(best.revenue)} · {best.store}, {unit} {best.date:%d %b %Y}"):
        st.altair_chart(revenue_chart(df, stores, dark, "Tanggal" if period == "Hari" else "Minggu mulai", 360),
                        width="stretch")


def section_stores(snap, store, start, end, stores, dark: bool):
    data = metrics.stores(snap, store, start, end)
    if not data["summary"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    summ = pd.DataFrame(data["summary"])
    with card("stores_table", "Ringkasan per cabang"):
        table = pd.DataFrame({
            "Cabang": summ["store"], "Omzet": summ["revenue"].map(rp), "Pesanan": summ["orders"].map(num),
            "Omzet/hari": summ["avg_daily_revenue"].map(rp),
            "Pesanan/hari": summ["avg_daily_orders"].map(lambda x: num(x, 1)),
            "Rata-rata belanja": summ["avg_order_value"].map(rp), "Hari tersibuk": summ["busiest_day"]})
        st.dataframe(table, hide_index=True, width="stretch")
    with card("stores_week", "Hari apa yang paling ramai?", "Rata-rata pesanan per hari"):
        wd = pd.DataFrame(data["by_weekday"])
        chart = alt.Chart(wd).mark_bar(cornerRadiusTopLeft=4, cornerRadiusTopRight=4).encode(
            x=alt.X("day:N", sort=DAYS_ID, title=None, axis=alt.Axis(labelAngle=0)),
            xOffset="store:N",
            y=alt.Y("avg_orders:Q", title=None),
            color=alt.Color("store:N", title=None, scale=store_scale(stores, dark), legend=alt.Legend(orient="top")),
            tooltip=[alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("day:N", title="Hari"),
                     alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                     alt.Tooltip("avg_revenue:Q", title="Rata-rata omzet", format=",.0f")]).properties(height=300)
        st.altair_chart(style_chart(chart, dark), width="stretch")


def section_menu(snap, store, start, end, dark: bool):
    data = metrics.top_menu(snap, store, start, end, limit=10)
    if not data["top"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    t = theme_tokens(dark)
    left, right = st.columns([3, 2], gap="medium")
    with left, card("menu_top", "10 menu terlaris", "Porsi terjual", stretch=True):
        top = pd.DataFrame(data["top"])
        chart = alt.Chart(top).mark_bar(color=t["primary_bar"], cornerRadiusTopRight=4, cornerRadiusBottomRight=4).encode(
            x=alt.X("qty:Q", title=None),
            y=alt.Y("item:N", sort="-x", title=None, axis=alt.Axis(labelLimit=220)),
            tooltip=[alt.Tooltip("item:N", title="Menu"), alt.Tooltip("qty:Q", title="Porsi", format=",.0f"),
                     alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"),
                     alt.Tooltip("revenue_share_pct:Q", title="% omzet", format=".1f")]).properties(height=360)
        st.altair_chart(style_chart(chart, dark), width="stretch")
    with right, card("menu_least", "10 menu paling jarang laku", f"dari {num(data['total_menu_sold'])} menu",
                     stretch=True):
        least = pd.DataFrame(data["least"])
        st.dataframe(pd.DataFrame({"Menu": least["item"], "Porsi": least["qty"].map(num),
                                   "Omzet": least["revenue"].map(rp)}),
                     hide_index=True, width="stretch", height=360)


def section_pairs(snap, store):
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
    together = "Dibeli bersama (kali)"
    with card("pairs", "Menu yang sering dibeli bersamaan", "Seluruh riwayat transaksi · cocok untuk paket hemat"):
        st.dataframe(
            pairs[cols].rename(columns={"orders_together": together, "store": "Cabang"}),
            hide_index=True, width="stretch",
            column_config={together: st.column_config.ProgressColumn(
                format="%d", min_value=0, max_value=int(pairs["orders_together"].max()), color=BRAND)})


CHAT_QUICK_PROMPTS = [
    "Ringkasan omzet bulan ini",
    "Jam paling ramai tiap shift?",
    "Bandingkan semua cabang",
    "Menu terlaris 30 hari terakhir",
    "Ide paket bundling menu",
    "Apa arti lift di pasangan menu?",
]


def _render_chat_visual(visual: dict, dark: bool):
    if not visual:
        return
    cards = visual.get("cards") or []
    if cards:
        cols = st.columns(min(4, len(cards)))
        for idx, c in enumerate(cards[:4]):
            cols[idx].metric(c["label"], c["value"])
    chart_data = visual.get("chart")
    if chart_data and chart_data.get("labels") and chart_data.get("values"):
        labels = chart_data["labels"]
        values = chart_data["values"]
        hi = chart_data.get("highlight")
        df_c = pd.DataFrame({
            "label": labels,
            "value": values,
            "is_peak": [i == hi for i in range(len(labels))],
        })
        t = theme_tokens(dark)
        y_axis = alt.Axis(labelExpr=AXIS_RP) if chart_data.get("unit") == "Rp" else alt.Axis()
        ch = (
            alt.Chart(df_c)
            .mark_bar(cornerRadiusTopLeft=4, cornerRadiusTopRight=4)
            .encode(
                x=alt.X("label:N", sort=labels, title=None, axis=alt.Axis(labelAngle=-35 if len(labels) > 10 else 0)),
                y=alt.Y("value:Q", title=chart_data.get("unit") or None, axis=y_axis),
                color=alt.condition(alt.datum.is_peak, alt.value(BRAND), alt.value(t["dim_bar"])),
                tooltip=[
                    alt.Tooltip("label:N", title="Label"),
                    alt.Tooltip("value:Q", title=chart_data.get("unit") or "Nilai", format=",.1f"),
                ],
            )
            .properties(height=220, title=chart_data.get("title", ""))
        )
        st.altair_chart(style_chart(ch, dark), width="stretch")
    ranking = visual.get("ranking")
    if ranking and ranking.get("rows"):
        rows = ranking["rows"]
        st.markdown(f"**{html.escape(ranking.get('title', 'Peringkat'))}**")
        st.markdown(bar_list([(r["label"], r["display"], r["value"]) for r in rows]), unsafe_allow_html=True)


def section_chatbot(snap, stores, dark: bool):
    """Halaman Asisten AI (adaptasi chatbot owner dari ml-service)."""
    ss = st.session_state
    svc = get_chatbot()
    if svc is None:
        st.error("Modul Asisten AI tidak bisa dimuat. Periksa aset model di `sarkop/chatbot/assets/`.")
        return

    ss.setdefault("chat_history", [])
    ss.setdefault("chat_previous", None)

    mode_label = (
        f"Gemini ({svc.gemini.model})" if svc.gemini.configured
        else "Mode fakta langsung (GEMINI_API_KEY belum diatur)"
    )
    with st.container(border=True, key="card_chat_controls"):
        c_store, c_period, c_clear = st.columns([1.2, 1.2, 0.7], vertical_alignment="bottom")
        with c_store:
            chat_store = st.selectbox("Cabang bawaan", [ALL] + stores, key="chat_store_pick")
        with c_period:
            period_labels = {
                "Otomatis": None,
                "Hari ini": "hari_ini",
                "Kemarin": "kemarin",
                "Minggu ini": "minggu_ini",
                "7 hari terakhir": "7_hari",
                "Bulan ini": "bulan_ini",
                "Bulan lalu": "bulan_lalu",
                "30 hari terakhir": "30_hari",
            }
            chat_period_label = st.selectbox("Periode bawaan", list(period_labels), key="chat_period_pick")
        with c_clear:
            if st.button("Hapus chat", icon=":material/delete_sweep:", width="stretch"):
                ss.chat_history = []
                ss.chat_previous = None
                st.rerun()
        st.caption(f"Mesin jawaban: {mode_label} · Semua angka dihitung langsung dari data dashboard.")

    st.markdown("<div class='sk-meta-line' style='margin-bottom:6px'>Contoh pertanyaan cepat:</div>", unsafe_allow_html=True)
    q_cols = st.columns(3)
    picked_prompt = None
    for idx, q_text in enumerate(CHAT_QUICK_PROMPTS):
        if q_cols[idx % 3].button(q_text, key=f"chat_quick_{idx}", width="stretch"):
            picked_prompt = q_text

    for msg in ss.chat_history:
        with st.chat_message(msg["role"]):
            st.markdown(msg["content"])
            if msg["role"] == "assistant":
                _render_chat_visual(msg.get("visual"), dark)
                facts = msg.get("facts") or []
                refs = msg.get("references") or []
                if facts or refs:
                    with st.expander("Lihat fakta & sumber", expanded=False):
                        for f in facts:
                            st.markdown(f"- {f}")
                        if refs:
                            st.caption("Sumber: " + " · ".join(refs))

    user_input = st.chat_input("Tanyakan omzet, jam ramai shift, cabang, menu, atau istilah dashboard...")
    prompt = picked_prompt or user_input
    if prompt:
        ss.chat_history.append({"role": "user", "content": prompt})
        chosen_store = "semua" if chat_store == ALL else chat_store
        chosen_period = period_labels[chat_period_label]
        ans = svc.reply(
            prompt,
            snap=snap,
            previous=ss.get("chat_previous"),
            store=chosen_store,
            period=chosen_period,
        )
        if ans.action == "answer" and ans.intent not in ("sapaan", "istilah"):
            ss.chat_previous = Previous(
                intent=ans.intent,
                store=ans.store,
                start=ans.period.start if ans.period else None,
                end=ans.period.end if ans.period else None,
                unit=ans.period.unit if ans.period else "range",
            )
        ss.chat_history.append({
            "role": "assistant",
            "content": ans.reply,
            "visual": ans.visual,
            "facts": list(ans.facts),
            "references": list(ans.references),
        })
        st.rerun()


# ------------------------------------------------------------------ kerangka halaman
def set_page(name: str):
    st.session_state.page = name


def sidebar(page: str):
    email = st.session_state.auth.get("email", "")
    with st.sidebar:
        st.markdown(brand_html() + "<div class='sk-nav-label'>Menu</div>", unsafe_allow_html=True)
        for i, (name, icon) in enumerate(PAGES.items()):
            st.button(name, icon=icon, key=f"nav_{i}", width="stretch",
                      type="primary" if name == page else "tertiary", on_click=set_page, args=(name,))
        st.markdown(
            f"<div class='sk-user'><span class='sk-avatar'>{html.escape(email[:1].upper() or '?')}</span>"
            f"<span>{html.escape(email)}</span></div>",
            unsafe_allow_html=True,
        )
        if st.button("Keluar", icon=":material/logout:", width="stretch"):
            logout()
            st.rerun()


def page_header(page: str):
    ss = st.session_state
    upd = datetime.fromtimestamp(ss.last_refresh, WIB).strftime("%d %b %Y, %H.%M")
    api_link = (
        f"<span>·</span><a class='sk-meta-link' href='{html.escape(config.API_URL)}/docs' target='_blank'>Dokumentasi API</a>"
        if config.API_URL else ""
    )
    push_note = (
        f"<span>·</span><span>API: {html.escape(ss['push_status'])}</span>"
        if ss.get("push_status") and ss["push_status"] != "ok" else ""
    )
    left, right = st.columns([5, 1], vertical_alignment="center")
    with left:
        st.markdown(
            f"<div class='sk-title-text'>{html.escape(page)}</div>"
            f"<div class='sk-meta-line'><span><span class='sk-status-dot'></span> Diperbarui {upd} WIB · "
            f"otomatis tiap {config.REFRESH_SECONDS // 60} menit</span>{api_link}{push_note}</div>",
            unsafe_allow_html=True,
        )
    with right:
        if st.button("Perbarui", icon=":material/refresh:", width="stretch"):
            ss.last_refresh = 0
            st.rerun()


def filters(meta):
    """Baris filter. Mengembalikan (cabang atau None, tanggal mulai, tanggal akhir)."""
    dmin, dmax = date.fromisoformat(meta["data_from"]), date.fromisoformat(meta["data_to"])
    with st.container(border=True, key="card_filters"):
        f_store, f_period, f_date = st.columns([1.1, 1.3, 1.3], vertical_alignment="bottom")
        with f_store:
            store_pick = st.selectbox("Cabang", [ALL] + meta["stores"])
        with f_period:
            period = st.segmented_control("Periode", list(PERIODS), default="Semua", key="period") or "Semua"
        start, end = dmin, dmax
        with f_date:
            if period == "Kustom":
                rng = st.date_input("Rentang tanggal", value=(dmin, dmax), min_value=dmin, max_value=dmax,
                                    format="DD/MM/YYYY")
                picked = list(rng) if isinstance(rng, (tuple, list)) else [rng]
                if picked:
                    start, end = min(picked), max(picked)
            else:
                if PERIODS[period]:
                    start = max(dmin, dmax - timedelta(days=PERIODS[period] - 1))
                st.markdown(f"<div class='sk-meta-line' style='padding-bottom:8px'>"
                            f"{start:%d %b %Y} – {end:%d %b %Y}</div>", unsafe_allow_html=True)
    start = max(dmin, min(dmax, start))
    end = max(dmin, min(dmax, end))
    return (None if store_pick == ALL else store_pick), start.isoformat(), end.isoformat()


def kpi_row(snap, store, start, end, dark: bool):
    k = metrics.kpi(snap, store, start, end)
    # Pembanding: periode sama panjang tepat sebelumnya, hanya bila datanya tersedia penuh.
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    prev_first = first - (last - first) - timedelta(days=1)
    prev = None
    if prev_first >= date.fromisoformat(snap["meta"]["data_from"]):
        prev = metrics.kpi(snap, store, prev_first.isoformat(), (first - timedelta(days=1)).isoformat())

    def change(key):
        return (k[key] - prev[key]) / prev[key] if prev and prev[key] else None

    daily = daily_totals(metrics.daily_sales(snap, store, start, end))
    revenue = [v[0] for v in daily]
    orders = [v[1] for v in daily]
    aov = [v[0] / v[1] for v in daily if v[1]]
    rolling = [sum(orders[max(0, i - 6):i + 1]) / len(orders[max(0, i - 6):i + 1]) for i in range(len(orders))]

    def note(text, key):
        return f"vs periode sebelumnya · {text}" if change(key) is not None else text

    st.markdown(
        "<div class='sk-kpis'>"
        + kpi_card("Total omzet", rp_short(k["revenue"]), note(rp(k["revenue"]), "revenue"),
                   "money", revenue, dark, change("revenue"))
        + kpi_card("Jumlah pesanan", num(k["orders"]), note(f"{num(k['active_days'])} hari buka", "orders"),
                   "receipt", orders, dark, change("orders"))
        + kpi_card("Rata-rata belanja", rp(k["avg_order_value"]), note("per struk", "avg_order_value"),
                   "basket", aov, dark, change("avg_order_value"))
        + kpi_card("Pesanan per hari", num(k["avg_daily_orders"], 1),
                   note(f"{rp_short(k['avg_daily_revenue'])} / hari", "avg_daily_orders"),
                   "calendar", rolling, dark, change("avg_daily_orders"))
        + "</div>",
        unsafe_allow_html=True,
    )


def daily_totals(rows):
    """Gabungkan omzet & pesanan semua cabang per tanggal (urut tanggal)."""
    out = {}
    for r in rows:
        v = out.setdefault(r["date"], [0.0, 0])
        v[0] += r["revenue"]
        v[1] += r["orders"]
    return [out[d] for d in sorted(out)]


# ------------------------------------------------------------------ halaman utama
def dashboard():
    ss = st.session_state
    dark = is_dark_theme()
    inject_theme_css(dark)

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
    page = ss.get("page", "Ringkasan")
    sidebar(page)
    page_header(page)

    if not (meta.get("data_from") and meta.get("data_to")):
        st.info("Belum ada data penjualan yang tersedia.")
        return

    if page == "Asisten AI":
        section_chatbot(snap, stores, dark)
        return

    store, start, end = filters(meta)
    shown = stores if store is None else [store]

    if page == "Ringkasan":
        kpi_row(snap, store, start, end, dark)
        section_overview(snap, store, start, end, shown, dark)
    elif page == "Rush Hour & Shift":
        section_rush(snap, store, start, end, shown, dark)
    elif page == "Tren Omzet":
        kpi_row(snap, store, start, end, dark)
        section_trend(snap, store, start, end, shown, dark)
    elif page == "Perbandingan Cabang":
        section_stores(snap, store, start, end, shown, dark)
    elif page == "Menu Terlaris":
        section_menu(snap, store, start, end, dark)
    else:
        section_pairs(snap, store)


if "auth" not in st.session_state:
    login_page()
else:
    dashboard()
