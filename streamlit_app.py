"""Dashboard penjualan Sarkop (Streamlit)."""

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
from sarkop.constants import DAYS_ID, SHIFT_COLORS, SHIFT_NAMES, SHIFTS, STORE_COLORS, shift_hours  # noqa: E402

st.set_page_config(page_title="Dashboard Penjualan Sarkop", page_icon="☕", layout="wide")

WIB = timezone(timedelta(hours=7))
ALL = "Semua cabang"
HOUR_ORDER = [h for s in SHIFT_NAMES for h in shift_hours(s)]
HOUR_LABELS = [f"{h:02d}" for h in HOUR_ORDER]


# ------------------------------------------------------------------ format
def rp(x) -> str:
    return "Rp " + f"{x:,.0f}".replace(",", ".")


def rp_short(x) -> str:
    for lim, suf in ((1e9, " M"), (1e6, " jt"), (1e3, " rb")):
        if abs(x) >= lim:
            return "Rp " + f"{x / lim:,.1f}".replace(".", ",") + suf
    return rp(x)


def num(x, d=0) -> str:
    return f"{x:,.{d}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def store_scale(stores):
    return alt.Scale(domain=stores, range=[STORE_COLORS.get(s, "#7c8b99") for s in stores])


# ------------------------------------------------------------------ auth
def login_page():
    st.markdown("<div style='height:6vh'></div>", unsafe_allow_html=True)
    _, mid, _ = st.columns([1, 1.2, 1])
    with mid:
        st.title("☕ Sarkop")
        st.caption("Masuk untuk melihat dashboard penjualan.")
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
def section_trend(snap, store, start, end, stores):
    st.subheader("Bagaimana tren omzet harian & mingguan?")
    period = st.radio("Tampilkan per", ["Hari", "Minggu"], horizontal=True, key="trend_period")
    df = pd.DataFrame(metrics.daily_sales(snap, store, start, end, "week" if period == "Minggu" else "day"))
    if df.empty:
        st.info("Tidak ada data pada rentang ini.")
        return
    df["date"] = pd.to_datetime(df["date"])
    base = alt.Chart(df).encode(
        x=alt.X("date:T", title=None),
        color=alt.Color("store:N", title="Cabang", scale=store_scale(stores), legend=alt.Legend(orient="top")),
        tooltip=[alt.Tooltip("date:T", title="Tanggal" if period == "Hari" else "Minggu mulai"),
                 alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"),
                 alt.Tooltip("orders:Q", title="Pesanan")])
    single_point = bool(period == "Minggu" or df.groupby("store")["date"].count().min() <= 1)
    st.altair_chart(base.mark_line(point=single_point).encode(y=alt.Y("revenue:Q", title="Omzet (Rp)")),
                    use_container_width=True)
    best = df.loc[df["revenue"].idxmax()]
    st.caption(f"Omzet tertinggi: **{rp(best.revenue)}** di {best.store} "
               f"({'tanggal' if period == 'Hari' else 'minggu mulai'} {best.date:%d %b %Y}).")


def section_rush(snap, store, start, end, stores):
    st.subheader("Kapan rush hour terjadi di tiap shift?")
    st.caption("Rata-rata jumlah pesanan per jam pada hari toko buka. "
               + " · ".join(s["label"] for s in SHIFTS))
    data = metrics.rush_hour(snap, store, start, end)
    if not data["by_hour"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    bh = pd.DataFrame(data["by_hour"])
    bh["jam"] = bh["hour"].map(lambda h: f"{h:02d}")
    peaks = pd.DataFrame(data["peaks"])
    for s in [x for x in stores if x in set(bh["store"])]:
        st.markdown(f"**{s}**")
        cols = st.columns(len(SHIFT_NAMES))
        for c, sh in zip(cols, SHIFT_NAMES):
            sub = peaks[(peaks.store == s) & (peaks.shift == sh)]
            if sub.empty:
                continue
            p = sub.iloc[0]
            c.metric(f"Shift {sh} — jam tersibuk", f"{p.peak_hour:02d}.00",
                     f"±{num(p.avg_orders_at_peak, 1)} pesanan/jam", delta_color="off")
        chart = alt.Chart(bh[bh.store == s]).mark_bar().encode(
            x=alt.X("jam:N", sort=HOUR_LABELS, title="Jam"),
            y=alt.Y("avg_orders:Q", title="Rata-rata pesanan"),
            color=alt.Color("shift:N", title="Shift", sort=SHIFT_NAMES,
                            scale=alt.Scale(domain=SHIFT_NAMES, range=[SHIFT_COLORS[x] for x in SHIFT_NAMES])),
            tooltip=[alt.Tooltip("hour_label:N", title="Jam"), alt.Tooltip("shift:N", title="Shift"),
                     alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                     alt.Tooltip("avg_revenue:Q", title="Rata-rata omzet", format=",.0f")]).properties(height=220)
        st.altair_chart(chart, use_container_width=True)

    with st.expander("Lihat pola per hari & jam"):
        hm = pd.DataFrame(data["heatmap"])
        hm["jam"] = hm["hour"].map(lambda h: f"{h:02d}")
        st.altair_chart(alt.Chart(hm).mark_rect().encode(
            x=alt.X("jam:N", sort=HOUR_LABELS, title="Jam"),
            y=alt.Y("day:N", sort=DAYS_ID, title=None),
            color=alt.Color("avg_orders:Q", title="Pesanan", scale=alt.Scale(scheme="orangered")),
            tooltip=[alt.Tooltip("day:N", title="Hari"), alt.Tooltip("jam:N", title="Jam"),
                     alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f")]).properties(height=260),
            use_container_width=True)
        st.caption("Semakin gelap warnanya, semakin ramai.")


def section_stores(snap, store, start, end, stores):
    st.subheader("Cabang & hari apa yang paling ramai?")
    data = metrics.stores(snap, store, start, end)
    if not data["summary"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    summ = pd.DataFrame(data["summary"])
    table = pd.DataFrame({
        "Cabang": summ["store"], "Omzet": summ["revenue"].map(rp), "Pesanan": summ["orders"].map(num),
        "Rata-rata omzet/hari": summ["avg_daily_revenue"].map(rp),
        "Rata-rata pesanan/hari": summ["avg_daily_orders"].map(lambda x: num(x, 1)),
        "Rata-rata belanja": summ["avg_order_value"].map(rp), "Hari paling ramai": summ["busiest_day"]})
    st.dataframe(table, hide_index=True, use_container_width=True)
    wd = pd.DataFrame(data["by_weekday"])
    st.altair_chart(alt.Chart(wd).mark_bar().encode(
        x=alt.X("day:N", sort=DAYS_ID, title=None),
        xOffset="store:N",
        y=alt.Y("avg_orders:Q", title="Rata-rata pesanan per hari"),
        color=alt.Color("store:N", title="Cabang", scale=store_scale(stores), legend=alt.Legend(orient="top")),
        tooltip=[alt.Tooltip("store:N", title="Cabang"), alt.Tooltip("day:N", title="Hari"),
                 alt.Tooltip("avg_orders:Q", title="Rata-rata pesanan", format=".1f"),
                 alt.Tooltip("avg_revenue:Q", title="Rata-rata omzet", format=",.0f")]).properties(height=300),
        use_container_width=True)


def section_menu(snap, store, start, end):
    st.subheader("Menu apa yang paling laku & mana yang jarang laku?")
    data = metrics.top_menu(snap, store, start, end, limit=10)
    if not data["top"]:
        st.info("Tidak ada data pada rentang ini.")
        return
    left, right = st.columns([3, 2])
    with left:
        st.markdown("**10 menu terlaris** (porsi terjual)")
        top = pd.DataFrame(data["top"])
        st.altair_chart(alt.Chart(top).mark_bar(color="#1f6f5c").encode(
            x=alt.X("qty:Q", title="Porsi terjual"), y=alt.Y("item:N", sort="-x", title=None),
            tooltip=[alt.Tooltip("item:N", title="Menu"), alt.Tooltip("qty:Q", title="Porsi", format=",.0f"),
                     alt.Tooltip("revenue:Q", title="Omzet", format=",.0f"),
                     alt.Tooltip("revenue_share_pct:Q", title="% omzet", format=".1f")]).properties(height=340),
            use_container_width=True)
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

    with st.sidebar:
        st.markdown(f"### ☕ Sarkop\n{ss.auth.get('email', '')}")
        upd = datetime.fromtimestamp(ss.last_refresh, WIB).strftime("%d %b %Y, %H.%M")
        st.caption(f"Terakhir diperbarui: **{upd} WIB**  \nOtomatis setiap {config.REFRESH_SECONDS // 60} menit.")
        if st.button("🔄 Perbarui sekarang", use_container_width=True):
            ss.last_refresh = 0
            st.rerun()
        st.divider()
        if has_dates:
            store_pick = st.selectbox("Cabang", [ALL] + stores)
            dmin, dmax = date.fromisoformat(meta["data_from"]), date.fromisoformat(meta["data_to"])
            rng = st.date_input("Rentang tanggal", value=(dmin, dmax), min_value=dmin, max_value=dmax,
                                format="DD/MM/YYYY")
            st.divider()
        if config.API_URL:
            st.markdown(f"[📄 Dokumentasi API publik]({config.API_URL}/docs)")
            if ss.get("push_status") and ss["push_status"] != "ok":
                st.caption(f"Kirim data ke API: {ss.push_status}")
        if st.button("Keluar", use_container_width=True):
            logout()
            st.rerun()

    if not has_dates:
        st.title("Dashboard Penjualan Sarkop")
        st.info("Belum ada data penjualan yang tersedia.")
        return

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

    st.title("Dashboard Penjualan Sarkop")
    st.caption(f"{store_pick} · {date.fromisoformat(start):%d %b %Y} – {date.fromisoformat(end):%d %b %Y}")

    k = metrics.kpi(snap, store, start, end)
    c = st.columns(4)
    c[0].metric("Total omzet", rp_short(k["revenue"]))
    c[1].metric("Jumlah pesanan", num(k["orders"]))
    c[2].metric("Rata-rata belanja per pesanan", rp(k["avg_order_value"]))
    c[3].metric("Rata-rata pesanan per hari", num(k["avg_daily_orders"], 1))

    tabs = st.tabs(["📈 Tren omzet", "⏰ Rush hour", "🏪 Cabang & hari", "🍽️ Menu laris", "🤝 Sering dibeli bersama"])
    with tabs[0]:
        section_trend(snap, store, start, end, shown)
    with tabs[1]:
        section_rush(snap, store, start, end, shown)
    with tabs[2]:
        section_stores(snap, store, start, end, shown)
    with tabs[3]:
        section_menu(snap, store, start, end)
    with tabs[4]:
        section_pairs(snap, store)


if "auth" not in st.session_state:
    login_page()
else:
    dashboard()
