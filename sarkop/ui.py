"""Tema, CSS, dan komponen tampilan dashboard Streamlit."""

import base64
import html
from contextlib import contextmanager
from pathlib import Path

import altair as alt
import streamlit as st

from .constants import STORE_COLORS, STORE_COLORS_DARK

LOGO_FILE = Path(__file__).resolve().parent.parent / "assets" / "sarkop_logo.png"
BRAND = "#C5381D"
BRAND_SOFT = "#EE9F8A"

# Mengganti tema di menu Streamlit tidak menjalankan ulang script, sehingga CSS dan grafik
# yang diwarnai dari Python tertinggal. Komponen ini membandingkan tema di browser dengan
# tema yang dipakai Python, lalu memicu rerun bila berbeda.
THEME_SYNC_JS = """
export default function ({ data, parentElement, setTriggerValue }) {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--st-background-color)";
    parentElement.appendChild(probe);
    let reported = data.dark;
    const check = () => {
        const rgb = getComputedStyle(probe).backgroundColor.match(/[\\d.]+/g);
        if (!rgb || Number(rgb[3] ?? 1) === 0) return;
        const dark = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 128;
        if (dark !== reported) {
            reported = dark;
            setTriggerValue("theme", dark);
        }
    };
    const timer = setInterval(check, 300);
    return () => {
        clearInterval(timer);
        probe.remove();
    };
}
"""
theme_sync = st.components.v2.component("sk_theme_sync", js=THEME_SYNC_JS)

# Ikon garis 24x24 untuk kartu KPI.
ICONS = {
    "money": "<rect x='3' y='6' width='18' height='12' rx='2'/><circle cx='12' cy='12' r='2.5'/>",
    "receipt": "<path d='M6 3h12v18l-3-2-3 2-3-2-3 2z'/><path d='M9 8h6M9 12h6'/>",
    "basket": "<path d='M4 9h16l-2 11H6z'/><path d='M9 9l3-5 3 5'/>",
    "calendar": "<rect x='4' y='5' width='16' height='15' rx='2'/><path d='M4 10h16M9 3v4M15 3v4'/>",
}


# ------------------------------------------------------------------ tema
def is_dark_theme() -> bool:
    try:
        return getattr(st.context.theme, "type", None) == "dark"
    except Exception:
        return False


def theme_tokens(dark: bool) -> dict[str, str]:
    common = {"ts": BRAND, "primary_bar": BRAND, "hm_mid": BRAND_SOFT, "hm_high": BRAND}
    if dark:
        return common | {
            "bg": "#0F1115",
            "surface": "#171A21",
            "muted_bg": "#1F232C",
            "border": "#2A2F3A",
            "border_strong": "#3B4252",
            "ink": "#E8E9ED",
            "muted": "#9AA0AC",
            "grid": "rgba(154, 160, 172, 0.14)",
            "dim_bar": "#323844",
            "hm_low": "#2D2321",
            "highlight": "rgba(238, 159, 138, 0.16)",
            "good": "#4ADE80",
            "bad": "#F87171",
            "shadow": "0 1px 2px rgba(0, 0, 0, 0.45)",
        }
    return common | {
        "bg": "#F4F5F7",
        "surface": "#FFFFFF",
        "muted_bg": "#F1F2F4",
        "border": "#E5E7EB",
        "border_strong": "#CBD0D8",
        "ink": "#1C1F26",
        "muted": "#646B78",
        "grid": "rgba(100, 107, 120, 0.16)",
        "dim_bar": "#D5D8DE",
        "hm_low": "#F1E9E6",
        "highlight": "rgba(238, 159, 138, 0.26)",
        "good": "#15803D",
        "bad": "#B91C1C",
        "shadow": "0 1px 3px rgba(16, 24, 40, 0.07)",
    }


def store_colors(dark: bool) -> dict[str, str]:
    return STORE_COLORS_DARK if dark else STORE_COLORS


def store_scale(stores, dark: bool):
    palette = store_colors(dark)
    return alt.Scale(domain=stores, range=[palette.get(s, "#8A909C") for s in stores])


def style_chart(chart, dark: bool):
    t = theme_tokens(dark)
    return (
        chart.configure(background="transparent")
        .configure_view(stroke=None)
        .configure_axis(labelColor=t["muted"], titleColor=t["muted"], gridColor=t["grid"],
                        domainColor=t["border"], tickColor=t["border"], titleFontWeight="normal")
        .configure_legend(labelColor=t["ink"], titleColor=t["muted"], symbolOpacity=1)
    )


def inject_theme_css(dark: bool) -> None:
    t = theme_tokens(dark)
    theme_sync(key="sk_theme_sync", data={"dark": dark}, on_theme_change=lambda: None)
    st.markdown(
        f"""
        <style>
        @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');
        :root, html, body, .stApp {{
            color-scheme: {"dark" if dark else "light"} !important;
            background-color: {t["bg"]};
            color: {t["ink"]};
            font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
            font-variant-numeric: tabular-nums;
        }}
        [data-testid="stHeader"] {{ background: transparent !important; }}
        .st-key-sk_theme_sync {{ display: none !important; }}
        .block-container {{ padding: 2.2rem 2rem 2.5rem; max-width: 1400px; }}
        .stApp p, .stApp li, .stApp label, .stApp h1, .stApp h2, .stApp h3 {{ color: {t["ink"]}; }}
        .stApp [data-testid="stCaptionContainer"] p {{ color: {t["muted"]} !important; }}

        /* sidebar */
        [data-testid="stSidebar"] {{
            background: {t["surface"]} !important;
            border-right: 1px solid {t["border"]};
        }}
        [data-testid="stSidebar"] [data-testid="stVerticalBlock"] {{ gap: 0.3rem; }}
        .sk-brand {{
            background: {BRAND};
            border-radius: 14px;
            padding: 6px 18px;
            margin-bottom: 14px;
            text-align: center;
        }}
        .sk-brand img {{ width: 100%; max-width: 190px; display: block; margin: 0 auto; }}
        .sk-nav-label {{
            font-size: 10.5px;
            font-weight: 700;
            letter-spacing: 0.12em;
            text-transform: uppercase;
            color: {t["muted"]};
            margin: 2px 0 0 6px;
            padding-bottom: 18px;
        }}
        [data-testid="stSidebar"] .stButton > button {{
            justify-content: flex-start;
            padding: 8px 12px;
            border-radius: 10px;
        }}
        [data-testid="stSidebar"] .stButton > button > div {{ justify-content: flex-start; }}
        [data-testid="stSidebar"] .stButton > button[kind="tertiary"] {{
            color: {t["muted"]};
            background: transparent;
            border: 1px solid transparent;
        }}
        [data-testid="stSidebar"] .stButton > button[kind="tertiary"]:hover {{
            color: {t["ink"]};
            background: {t["highlight"]};
        }}
        [data-testid="stSidebar"] .stButton > button[kind="tertiary"] p {{ color: inherit; }}
        .sk-user {{
            margin-top: 18px;
            margin-bottom: 8px;
            padding: 12px 6px 14px;
            border-top: 1px solid {t["border"]};
            display: flex;
            gap: 10px;
            align-items: center;
            font-size: 12px;
            color: {t["muted"]};
            overflow: hidden;
        }}
        .sk-avatar {{
            flex: 0 0 30px;
            height: 30px;
            border-radius: 50%;
            background: {t["highlight"]};
            color: {BRAND_SOFT if dark else BRAND};
            display: grid;
            place-items: center;
            font-weight: 800;
        }}

        /* kepala halaman */
        .sk-title-text {{
            font-size: 24px;
            font-weight: 800;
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
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: {t["good"]};
            display: inline-block;
            margin-right: 3px;
        }}
        .sk-meta-link {{ color: {t["ink"]}; text-underline-offset: 3px; }}

        /* input */
        [data-testid="stForm"] {{
            background-color: {t["surface"]} !important;
            border: 1px solid {t["border"]} !important;
            border-radius: 14px !important;
            padding: 18px 20px !important;
        }}
        [data-testid="stTextInput"] [data-baseweb="input"],
        [data-testid="stTextInput"] [data-baseweb="base-input"],
        [data-testid="stDateInput"] [data-baseweb="input"],
        [data-testid="stDateInput"] [data-baseweb="base-input"],
        [data-testid="stSelectbox"] [data-baseweb="select"] > div {{
            background-color: {t["surface"]} !important;
            border-color: {t["border"]} !important;
            color: {t["ink"]} !important;
        }}
        [data-testid="stTextInput"] input,
        [data-testid="stDateInput"] input {{
            color: {t["ink"]} !important;
            -webkit-text-fill-color: {t["ink"]} !important;
        }}
        [data-baseweb="popover"] > div,
        [data-baseweb="menu"],
        [role="listbox"],
        [data-baseweb="calendar"] {{
            background-color: {t["surface"]} !important;
            color: {t["ink"]} !important;
        }}
        [role="listbox"] [role="option"]:hover,
        [role="listbox"] [aria-selected="true"] {{ background-color: {t["highlight"]} !important; }}

        /* tombol */
        .stButton > button, .stFormSubmitButton > button {{
            border-radius: 10px;
            border: 1px solid {t["border"]};
            background: {t["surface"]};
            color: {t["ink"]};
            font-weight: 600;
            font-size: 13px;
        }}
        .stButton > button:hover {{ background: {t["highlight"]}; border-color: {BRAND_SOFT}; }}
        .stApp .stButton > button[kind="primary"], .stApp .stFormSubmitButton > button[kind^="primary"] {{
            background: {BRAND};
            color: #FFFFFF;
            border-color: {BRAND};
        }}
        .stApp .stButton > button[kind="primary"] p, .stApp .stButton > button[kind="primary"] span,
        .stApp .stFormSubmitButton > button[kind^="primary"] p {{ color: #FFFFFF !important; }}

        /* panel */
        [class*="st-key-card_"] {{
            background: {t["surface"]};
            border: 1px solid {t["border"]} !important;
            border-radius: 14px !important;
            box-shadow: {t["shadow"]};
            padding: 16px 18px !important;
        }}
        .sk-card-head {{
            display: flex;
            justify-content: space-between;
            align-items: baseline;
            flex-wrap: wrap;
            gap: 4px 12px;
            padding-bottom: 10px;
            border-bottom: 1px solid {t["border"]};
        }}
        .sk-card-title {{ font-size: 14.5px; font-weight: 700; color: {t["ink"]}; }}
        .sk-card-sub {{ font-size: 12px; color: {t["muted"]}; }}

        /* KPI */
        .sk-kpis {{
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(215px, 1fr));
            gap: 14px;
            margin-bottom: 16px;
        }}
        .sk-kpi {{
            position: relative;
            background: {t["surface"]};
            border: 1px solid {t["border"]};
            border-radius: 14px;
            box-shadow: {t["shadow"]};
            padding: 15px 16px 0;
            overflow: hidden;
        }}
        .sk-kpi-top {{ display: flex; align-items: center; justify-content: space-between; gap: 8px; }}
        .sk-kpi-label {{ font-size: 12.5px; font-weight: 600; color: {t["muted"]}; }}
        .sk-kpi-icon {{
            width: 34px;
            height: 34px;
            border-radius: 10px;
            background: {t["highlight"]};
            color: {BRAND_SOFT if dark else BRAND};
            display: grid;
            place-items: center;
        }}
        .sk-kpi-value {{
            font-size: 25px;
            font-weight: 800;
            letter-spacing: -0.02em;
            color: {t["ink"]};
            margin-top: 6px;
        }}
        .sk-kpi-note {{ font-size: 11.5px; color: {t["muted"]}; min-height: 34px; }}
        .sk-delta {{ font-weight: 700; margin-right: 5px; }}
        .sk-delta.up {{ color: {t["good"]}; }}
        .sk-delta.down {{ color: {t["bad"]}; }}
        .sk-spark {{ display: block; width: calc(100% + 32px); height: 44px; margin: 4px -16px 0; }}

        /* daftar batang */
        .sk-bar-row {{ margin: 0 0 12px; }}
        .sk-bar-top {{ display: flex; justify-content: space-between; gap: 10px; font-size: 12.5px; }}
        .sk-bar-top b {{ font-weight: 600; }}
        .sk-bar-top span {{ color: {t["muted"]}; white-space: nowrap; }}
        .sk-bar-track {{ height: 7px; border-radius: 4px; background: {t["muted_bg"]}; margin-top: 5px; }}
        .sk-bar-fill {{ height: 7px; border-radius: 4px; background: {BRAND}; }}
        .sk-legend-row {{
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 12.5px;
            padding: 6px 0;
            border-top: 1px solid {t["border"]};
        }}
        .sk-legend-row span:last-child {{ margin-left: auto; color: {t["muted"]}; }}
        .sk-dot {{ width: 9px; height: 9px; border-radius: 3px; flex: 0 0 9px; }}

        /* shift */
        .sk-shift-table {{ width: 100%; border-collapse: collapse; font-size: 12.5px; }}
        .sk-shift-table th {{
            text-align: left;
            font-size: 11px;
            font-weight: 600;
            color: {t["muted"]};
            padding: 8px 10px;
            border: 0;
            background: {t["muted_bg"]};
        }}
        .sk-shift-table td {{
            padding: 9px 10px;
            border: 0;
            border-bottom: 1px solid {t["border"]};
            color: {t["ink"]};
        }}
        .sk-shift-table th.r, .sk-shift-table td.r {{ text-align: right; }}
        .sk-shift-table tr {{ border: 0; }}
        .sk-shift-table tr:last-child td {{ border-bottom: 0; }}
        .sk-shift-table tr.is-selected {{ background: {t["highlight"]}; }}
        .sk-shift-table tr.is-dimmed {{ opacity: 0.45; }}
        .sk-shift-tag {{ display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }}
        .sk-shift-swatch {{ width: 8px; height: 8px; border-radius: 2px; display: inline-block; }}
        .sk-mono-sub {{
            font-family: 'JetBrains Mono', monospace;
            font-size: 11px;
            color: {t["muted"]};
            padding-left: 14px;
        }}
        .sk-peak-pill {{ font-family: 'JetBrains Mono', monospace; font-weight: 600; font-size: 12px; }}
        .sk-gantt-wrap {{ margin-top: 6px; }}
        .sk-subpanel-lbl {{ font-size: 11.5px; font-weight: 600; color: {t["muted"]}; margin-bottom: 8px; }}
        .sk-gantt-row {{
            display: grid;
            grid-template-columns: repeat(24, minmax(0, 1fr));
            gap: 2px;
            margin-bottom: 4px;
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
        .sk-gantt-pill.dimmed {{ opacity: 0.35; }}
        </style>
        """,
        unsafe_allow_html=True,
    )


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


# ------------------------------------------------------------------ komponen
def brand_html() -> str:
    try:
        data = base64.b64encode(LOGO_FILE.read_bytes()).decode()
    except OSError:
        return "<div class='sk-brand' style='color:#fff;font:700 30px Georgia,serif;padding:14px'>Sarkop.</div>"
    return f"<div class='sk-brand'><img src='data:image/png;base64,{data}' alt='Sarkop'></div>"


@contextmanager
def card(key: str, title: str, sub: str = "", stretch: bool = False):
    """Panel berjudul. `stretch` menyamakan tinggi panel yang bersebelahan."""
    with st.container(border=True, key=f"card_{key}", height="stretch" if stretch else "content"):
        st.markdown(
            f"<div class='sk-card-head'><span class='sk-card-title'>{html.escape(title)}</span>"
            f"<span class='sk-card-sub'>{html.escape(sub)}</span></div>",
            unsafe_allow_html=True,
        )
        yield


def sparkline(values, color: str) -> str:
    if len(values) < 2:
        return "<svg class='sk-spark'></svg>"
    lo, hi = min(values), max(values)
    span = (hi - lo) or 1
    pts = " ".join(f"{i * 200 / (len(values) - 1):.1f},{38 - (v - lo) / span * 32:.1f}"
                   for i, v in enumerate(values))
    return (
        "<svg class='sk-spark' viewBox='0 0 200 44' preserveAspectRatio='none' aria-hidden='true'>"
        f"<polygon points='0,44 {pts} 200,44' fill='{BRAND_SOFT}' fill-opacity='0.2'/>"
        f"<polyline points='{pts}' fill='none' stroke='{color}' stroke-width='1.8' "
        "vector-effect='non-scaling-stroke'/></svg>"
    )


def kpi_card(label: str, value: str, note: str, icon: str, series, dark: bool, change=None) -> str:
    """`change` = perubahan relatif terhadap periode sebelumnya, atau None bila tidak ada pembanding."""
    delta = ""
    if change is not None:
        arrow, cls = ("▲", "up") if change >= 0 else ("▼", "down")
        delta = f"<span class='sk-delta {cls}'>{arrow} {num(abs(change) * 100, 1)}%</span>"
    return (
        "<div class='sk-kpi'>"
        f"<div class='sk-kpi-top'><span class='sk-kpi-label'>{label}</span><span class='sk-kpi-icon'>"
        "<svg width='19' height='19' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.8' "
        f"stroke-linecap='round' stroke-linejoin='round'>{ICONS[icon]}</svg></span></div>"
        f"<div class='sk-kpi-value'>{value}</div>"
        f"<div class='sk-kpi-note'>{delta}{note}</div>"
        f"{sparkline(series, BRAND_SOFT if dark else BRAND)}</div>"
    )


def bar_list(rows) -> str:
    """rows: [(nama, keterangan, nilai)] - batang diskalakan terhadap nilai terbesar."""
    top = max((v for _, _, v in rows), default=0) or 1
    return "".join(
        f"<div class='sk-bar-row'><div class='sk-bar-top'><b>{html.escape(str(name))}</b><span>{note}</span></div>"
        f"<div class='sk-bar-track'><div class='sk-bar-fill' style='width:{max(v / top * 100, 1):.1f}%'></div></div></div>"
        for name, note, v in rows
    )
