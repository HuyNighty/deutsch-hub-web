import { useId, useRef, useState } from "react";
import { Button } from "@/shared/ui/components/button";
import styles from "./StructuredLesson.module.scss";

const roleLabels = { CONTEXT: "Hội thoại", VOCABULARY: "Từ vựng" };

function Translations({ entry, english, vietnamese }) {
  return (english || vietnamese) && (
    <div className={styles.translations}>
      {english && <p lang="en">{entry.en}</p>}
      {vietnamese && <p lang="vi">{entry.vi}</p>}
    </div>
  );
}

function Transcript({ text, english, vietnamese }) {
  return (
    <>
      <div className={styles.introduction}>
        <p className={styles.label}>Bối cảnh</p>
        <p lang="vi">{text.contextVi}</p>
      </div>
      <ol className={styles.dialogue} aria-label="Các lượt thoại">
        {text.dialogue.map((line, index) => (
          <li key={index} className={styles.dialogueRow}>
            <strong className={styles.speaker}>{line.speaker}</strong>
            <p className={styles.german} lang="de">{line.de}</p>
            <Translations entry={line} english={english} vietnamese={vietnamese} />
          </li>
        ))}
      </ol>
    </>
  );
}

function Vocabulary({ text, english, vietnamese }) {
  return (
    <ol className={styles.vocabulary} aria-label="Các mục từ">
      {text.entries.map((entry, index) => (
        <li key={index} className={styles.word}>
          <p className={styles.german} lang="de">{entry.de}</p>
          <Translations entry={entry} english={english} vietnamese={vietnamese} />
        </li>
      ))}
    </ol>
  );
}

export default function StructuredLesson({ milestones }) {
  const [selection, setSelection] = useState(null);
  const [english, setEnglish] = useState(true);
  const [vietnamese, setVietnamese] = useState(true);
  const milestoneTitleId = useId();
  const activityPanelId = useId();
  const activityHeading = useRef(null);
  const milestone = milestones.find(({ id }) => id === selection?.milestoneId) ?? milestones[0];
  const activity = milestone.activities.find(({ id }) => id === selection?.activityId) ?? milestone.activities[0];
  // Keep valid IDs on a canonical refresh and forget IDs removed from the current lesson.
  if (selection && (selection.milestoneId !== milestone.id || selection.activityId !== activity.id)) {
    setSelection({ milestoneId: milestone.id, activityId: activity.id });
  }

  const activities = milestones.flatMap((entry) => entry.activities.map(({ id }) => ({
    milestoneId: entry.id, activityId: id,
  })));
  const index = activities.findIndex(({ activityId }) => activityId === activity.id);
  const previous = activities[index - 1];
  const next = activities[index + 1];

  function step(target) {
    if (!target) return;
    setSelection(target);
    activityHeading.current?.focus();
  }

  return (
    <div className={styles.lesson}>
      <nav className={styles.situations} aria-label="Tình huống">
        <p className={styles.label} aria-hidden="true">Tình huống</p>
        <ol className={styles.choices}>
          {milestones.map((entry) => (
            <li key={entry.id}>
              <Button size="sm" variant={entry.id === milestone.id ? "primary" : "outline"}
                aria-current={entry.id === milestone.id ? "true" : undefined}
                aria-controls={activityPanelId}
                onClick={() => {
                  if (entry.id !== milestone.id) setSelection({ milestoneId: entry.id, activityId: entry.activities[0].id });
                }}>
                {entry.id === milestone.id && <span aria-hidden="true">✓</span>}
                {entry.title}
              </Button>
            </li>
          ))}
        </ol>
      </nav>

      <section className={styles.situation} aria-labelledby={milestoneTitleId}>
        <div className={styles.situationHeader}>
          <h2 id={milestoneTitleId} tabIndex={-1} ref={activityHeading}>{milestone.title}</h2>
          <nav aria-label="Hoạt động">
            <ol className={styles.choices}>
              {milestone.activities.map((entry, position) => (
                <li key={entry.id}>
                  <Button size="sm" variant={entry.id === activity.id ? "primary" : "outline"}
                    aria-current={entry.id === activity.id ? "step" : undefined}
                    aria-controls={activityPanelId}
                    onClick={() => setSelection({ milestoneId: milestone.id, activityId: entry.id })}>
                    {entry.id === activity.id && <span aria-hidden="true">✓</span>}
                    {roleLabels[entry.role]}
                    {milestone.activities.filter(({ role }) => role === entry.role).length > 1 && ` ${position + 1}`}
                  </Button>
                </li>
              ))}
            </ol>
          </nav>
        </div>

        <fieldset className={styles.languages}>
          <legend className={styles.label}>Bản dịch</legend>
          <Button size="sm" variant={english ? "primary" : "outline"}
            aria-pressed={english} onClick={() => setEnglish((value) => !value)}>Tiếng Anh</Button>
          <Button size="sm" variant={vietnamese ? "primary" : "outline"}
            aria-pressed={vietnamese} onClick={() => setVietnamese((value) => !value)}>Tiếng Việt</Button>
        </fieldset>

        <div id={activityPanelId} className={styles.activity}>
          {activity.content.map(({ id, title, text }) => (
            <article key={id} className={styles.resource}>
              <h3>{title}</h3>
              {activity.role === "CONTEXT"
                ? <Transcript text={text} english={english} vietnamese={vietnamese} />
                : <Vocabulary text={text} english={english} vietnamese={vietnamese} />}
            </article>
          ))}
        </div>

        <nav className={styles.steps} aria-label="Điều hướng hoạt động">
          <Button variant="outline" disabled={!previous} onClick={() => step(previous)}>
            <span aria-hidden="true">←</span> Hoạt động trước
          </Button>
          <Button disabled={!next} onClick={() => step(next)}>
            Tiếp tục <span aria-hidden="true">→</span>
          </Button>
        </nav>
        <output className={next ? styles.visuallyHidden : styles.status}>
          {next ? roleLabels[activity.role] + " · " + milestone.title : "Đây là hoạt động cuối của bài học."}
        </output>
      </section>
    </div>
  );
}
