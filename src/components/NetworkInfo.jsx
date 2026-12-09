import React from "react";
import "../CSS/NetworkInfo.css";
import { mission, devices, straightTalk } from "../data/networkInfo";

export default function NetworkInfo({ onJoin }) {
  return (
    <section className="ni">
      {/* ---------- MISSION ---------- */}
      <div className="ni-block">
        <div className="ni-inner">
          <div className="ni-eyebrow">{mission.eyebrow}</div>
          <h2 className="ni-title">
            {mission.titleLine1}
            <span className="ni-title-accent">{mission.titleLine2}</span>
          </h2>
          <p className="ni-body">{mission.body}</p>

          <div className="ni-grid">
            {mission.cards.map((c) => (
              <article className="ni-card ni-card-top" key={c.num}>
                <div className="ni-num">{c.num}</div>
                <div className="ni-label">{c.label}</div>
                <p className="ni-text">{c.text}</p>
              </article>
            ))}
          </div>

          <div className="ni-statbar">
            <div className="ni-stats">
              {mission.stats.map((s) => (
                <div key={s.value}>
                  <div className={`ni-stat-value ${s.color}`}>{s.value}</div>
                  <div className="ni-stat-label">{s.label}</div>
                </div>
              ))}
            </div>
            <button className="ni-cta" onClick={onJoin}>
              {mission.cta.label}
            </button>
          </div>
        </div>
      </div>

      {/* ---------- DEVICES ---------- */}
      <div className="ni-block">
        <div className="ni-inner">
          <div className="ni-eyebrow">{devices.eyebrow}</div>
          <p className="ni-body">{devices.intro}</p>

          <div className="ni-grid">
            {devices.items.map((d) => (
              <article
                key={d.type}
                className={`ni-card ni-device ${d.yours ? "is-yours" : ""}`}
              >
                <div className="ni-device-head">
                  <span className="ni-label">{d.type}</span>
                  {d.yours && <span className="ni-badge">Your device</span>}
                </div>

                <div className="ni-device-img">
                  {d.image ? (
                    <img src={d.image} alt={d.type} />
                  ) : (
                    <div className="ni-img-placeholder" />
                  )}
                </div>

                <div className="ni-hash-label">Hashrate · {d.hashrateNote}</div>
                <div className="ni-hash">
                  {d.hashrate} <span>H/s</span>
                </div>

                <div className="ni-rows">
                  {d.rows.map((r) => (
                    <div className="ni-row" key={r.label}>
                      <span>{r.label}</span>
                      <strong className={r.tone || ""}>{r.value}</strong>
                    </div>
                  ))}
                </div>

                <p className="ni-note">{d.note}</p>
              </article>
            ))}
          </div>

          <div className="ni-talk">
            <div className="ni-talk-label">{straightTalk.label}</div>
            <p>{straightTalk.text}</p>
          </div>
        </div>
      </div>
    </section>
  );
}