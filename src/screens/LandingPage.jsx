import "./landingPage.css";

export default function LandingPage({ onEnter }) {
  return (
    <main className="landing-page" aria-label="ZAP landing page">
      <iframe
        className="landing-page__frame"
        title="ZAP FC — Read the moment"
        src="/zap-fc-landing.html"
      />
      <button className="landing-page__skip" type="button" onClick={onEnter}>
        Skip to game
      </button>
    </main>
  );
}
