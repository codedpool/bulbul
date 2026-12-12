// SPDX-License-Identifier: GPL-3.0-only
// Copyright (c) 2026 Romanch Roshan Singh

import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useMascot } from "../mascot.js";
import upiQr from "../assets/sponsor/upi-qr.jpg";
import payUpi from "../assets/sponsor/pay-upi.webp";
import payPaypal from "../assets/sponsor/pay-paypal.webp";
import payGithub from "../assets/sponsor/pay-github.webp";
import { PaneHeader } from "../components/SettingsKit.jsx";
import { IS_ANDROID } from "../platform.js";
import "./Sponsor.css";

// Payment details live here only, so change them in one place.
const UPI_ID = "romanch1310-3@okhdfcbank";
const PAYPAL_URL = "https://paypal.me/romanch01";
const GITHUB_URL = "https://github.com/sponsors/codedpool";
// Same deep link the website uses. Android answers it with its own list of the
// UPI apps installed on the phone (GPay, PhonePe, Paytm, ...).
const UPI_LINK = `upi://pay?pa=${UPI_ID}&pn=Romanch&cu=INR&tn=Bulbul`;

// A button that copies `text` and says "Copied" for a moment.
function CopyButton({ text, label = "Copy", className = "" }) {
  const [done, setDone] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 1600);
    } catch {
      /* clipboard unavailable: the text is on screen to select by hand */
    }
  }
  return (
    <button type="button" className={`sp-btn sp-btn-quiet ${className}`} onClick={copy} aria-live="polite">
      {done ? "Copied" : label}
    </button>
  );
}

function open(url) {
  openUrl(url).catch(() => {});
}

// `compact` is the version inside the Settings window: same content and the same
// in-app page, laid out for the narrower pane.
function PhoneSponsor() {
  const [upiFail, setUpiFail] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  async function openUpi() {
    setUpiFail(false);
    try {
      await openUrl(UPI_LINK);
    } catch {
      setUpiFail(true);
    }
  }
  return (
    <div className="page sponsor-page sp-phone">
      <header className="sp-phone-head">
        <img className="sp-phone-bird" src={payUpi} alt="" aria-hidden draggable={false} />
        <div>
          <h1>Bulbul stays free.</h1>
          <p>No subscription, no paywall. If it saves you time, here are three ways to chip in.</p>
        </div>
      </header>

      <section className="sp-phone-upi" aria-labelledby="sp-upi-title">
        <h2 id="sp-upi-title" className="sp-title">
          UPI <span className="sp-meta">India</span>
        </h2>
        <button type="button" className="sp-phone-cta" onClick={openUpi}>
          Open UPI app
        </button>
        <p className="sp-text">Pick GPay, PhonePe, Paytm or any UPI app on this phone. The payee is filled in for you.</p>
        {upiFail && (
          <p className="sp-phone-warn" role="alert">
            No UPI app answered. Copy the ID below and paste it into your UPI app instead.
          </p>
        )}
        <div className="sp-id">
          <span className="sp-id-label">UPI ID</span>
          <div className="sp-id-row">
            <code>{UPI_ID}</code>
            <CopyButton text={UPI_ID} label="Copy ID" />
          </div>
        </div>
        <button
          type="button"
          className="sp-phone-qr-toggle"
          aria-expanded={qrOpen}
          onClick={() => setQrOpen((v) => !v)}
        >
          {qrOpen ? "Hide QR code" : "Show QR code"}
        </button>
        {qrOpen && (
          <div className="sp-qr sp-phone-qr">
            <img src={upiQr} alt={`UPI QR code for ${UPI_ID}`} draggable={false} />
          </div>
        )}
      </section>

      <ul className="sp-phone-list">
        <li>
          <img className="sp-phone-ico" src={payPaypal} alt="" aria-hidden draggable={false} />
          <div className="sp-phone-text">
            <h2 className="sp-title">PayPal</h2>
            <p className="sp-text">From anywhere, with a card or your PayPal balance.</p>
          </div>
          <button type="button" className="sp-btn sp-btn-primary" onClick={() => open(PAYPAL_URL)}>Open</button>
        </li>
        <li>
          <img className="sp-phone-ico" src={payGithub} alt="" aria-hidden draggable={false} />
          <div className="sp-phone-text">
            <h2 className="sp-title">GitHub Sponsors</h2>
            <p className="sp-text">Once or every month, from your GitHub account.</p>
          </div>
          <button type="button" className="sp-btn sp-btn-primary" onClick={() => open(GITHUB_URL)}>Open</button>
        </li>
      </ul>

      <p className="sp-foot">
        Contributions go toward the website and domain, testing devices, and the time it takes to keep Bulbul free on
        every platform. A star on GitHub helps too. Thank you for using it.
      </p>
    </div>
  );
}

export default function SponsorView({ compact = false }) {
  useMascot(compact ? "settings" : "page", "sponsor");
  if (IS_ANDROID) return <PhoneSponsor />;
  const linkLabel = compact ? "Copy" : "Copy link";

  return (
    <div className={compact ? "sponsor-page sp-compact" : "page flat-page sponsor-page"}>
      {compact ? (
        <PaneHeader
          title="Sponsor Bulbul"
          lede="Bulbul stays free, with no subscription and no paywall. If it saves you time, here are three ways to chip in. A star on GitHub means a lot too."
        />
      ) : (
        <header className="page-header">
          <h1>Bulbul stays free. Help keep it alive.</h1>
          <p className="muted small">
            I'm an open-source developer from a small town in India, building free tools for everyone. Bulbul has no
            subscription and no paywall. If it saves you time and you'd like to chip in, here are three ways. A star on
            GitHub means a lot too.
          </p>
        </header>
      )}

      <section className="sp-upi" aria-labelledby="sp-upi-title">
        <img className="sp-bird sp-bird-upi" src={payUpi} alt="" aria-hidden draggable={false} />
        <div className="sp-qr">
          <img src={upiQr} alt={`UPI QR code for ${UPI_ID}`} draggable={false} />
        </div>
        <div className="sp-upi-info">
          <h2 id="sp-upi-title" className="sp-title">
            UPI <span className="sp-meta">India</span>
          </h2>
          <p className="sp-text">Scan with GPay, PhonePe, Paytm, or any UPI app. It works from this screen too.</p>
          <div className="sp-id">
            <span className="sp-id-label">UPI ID</span>
            <div className="sp-id-row">
              <code>{UPI_ID}</code>
              <CopyButton text={UPI_ID} label="Copy ID" />
            </div>
          </div>
        </div>
      </section>

      <div className="sp-pair">
        <section className="sp-card" aria-labelledby="sp-paypal-title">
          <img className="sp-bird" src={payPaypal} alt="" aria-hidden draggable={false} />
          <div className="sp-card-body">
            <h2 id="sp-paypal-title" className="sp-title">PayPal</h2>
            <p className="sp-text">From anywhere, with a card or your PayPal balance.</p>
            <div className="sp-actions">
              <button type="button" className="sp-btn sp-btn-primary" onClick={() => open(PAYPAL_URL)}>
                Open PayPal
              </button>
              <CopyButton text={PAYPAL_URL} label={linkLabel} />
            </div>
          </div>
        </section>

        <section className="sp-card" aria-labelledby="sp-github-title">
          <img className="sp-bird" src={payGithub} alt="" aria-hidden draggable={false} />
          <div className="sp-card-body">
            <h2 id="sp-github-title" className="sp-title">GitHub Sponsors</h2>
            <p className="sp-text">Sponsor once or every month, from your GitHub account.</p>
            <div className="sp-actions">
              <button type="button" className="sp-btn sp-btn-primary" onClick={() => open(GITHUB_URL)}>
                Open GitHub
              </button>
              <CopyButton text={GITHUB_URL} label={linkLabel} />
            </div>
          </div>
        </section>
      </div>

      <p className="sp-foot">
        Contributions go toward the website and domain, testing devices, and the time it takes to keep Bulbul free on
        every platform. Thank you for using it.
      </p>
    </div>
  );
}
