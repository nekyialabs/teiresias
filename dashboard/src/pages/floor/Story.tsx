/**
 * The plain story at the head of the floor when a mind is not answering, their calls are refused or fail, or a night pass
 * failed: what the house saw, what is safe, what it cannot tell, and the steps. It is words and links; it changes nothing
 * itself (the connectors are in their settings, a drawer over Self, and that is where a new secret is made).
 */

import { ButtonLink } from "../../kit";
import { floorPath, mindPath } from "../../lib/routes";
import type { HomeCardOk } from "../../lib/types";
import type { Step, Story } from "../../lib/views/floor";

function StepAction({ step, card }: { step: Step; card: HomeCardOk }) {
  if (!step.action) return null;
  const to = step.action.to === "settings"
    ? mindPath(card.slug, "settings")
    : floorPath(card.slug, "logs", step.action.filter ? `filter=${step.action.filter}` : "");
  return <div><ButtonLink small to={to}>{step.action.label}</ButtonLink></div>;
}

export function StoryBlock({ story, card }: { story: Story; card: HomeCardOk }) {
  const name = card.mind.name;
  return (
    <>
      <div className="floor-alert">
        <p className="lead">{story.lead}</p>
        {story.detail && <p className="small muted">{story.detail}</p>}
        {story.cannotTell && <p className="small muted">{story.cannotTell}</p>}
      </div>

      <section className="floor-steps-block" aria-labelledby="floor-steps">
        <h2 id="floor-steps" className="floor-kicker">What to do</h2>
        <ol className="floor-steps">
          {story.steps.map((step, i) => (
            <li key={step.id}>
              <span className="n mono" aria-hidden="true">{i + 1}</span>
              <div className="body">
                <span className="say">{step.text}</span>
                <StepAction step={step} card={card} />
                {step.hint && <span className="muted">{step.hint}</span>}
                {step.id === "wait" && story.waiting && (
                  <div className="fill">
                    <div className="track" role="progressbar" aria-label={story.waiting} aria-valuetext={`Waiting for ${name}'s next call`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={0}>
                      <span style={{ width: "0%" }} />
                    </div>
                    <span className="words-beside">{story.waiting}</span>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      </section>

      {story.also && <p className="muted floor-also">{story.also}</p>}
    </>
  );
}
