import { useId, useRef, useState } from "react";
import { Button } from "@/shared/ui/components/button";
import useStructuredLearningState from "../../hooks/useStructuredLearningState";
import { ActivityCredit, LearningStatePanel } from "./LearningStatePanel";
import { LessonReflection } from "./LearningReflection";
import PracticePlayer from "./PracticePlayer";
import VocabularyRecall from "./VocabularyRecall";
import styles from "./StructuredLesson.module.scss";

const roleLabels = { CONTEXT: "Hội thoại", VOCABULARY: "Từ vựng", PRACTICE: "Luyện tập" };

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

export default function StructuredLesson({ detail }) {
  const learning = useStructuredLearningState(detail);
  const initialMilestone = detail.milestones[0];
  const [selection, setSelection] = useState(() => ({
    activityId: initialMilestone.activities[0].id,
    milestoneId: initialMilestone.id,
    awaitResume: detail.fingerprintStatus === "valid",
  }));
  const [english, setEnglish] = useState(true);
  const [vietnamese, setVietnamese] = useState(true);
  const [recall, setRecall] = useState(false);
  const [reflectionOpen, setReflectionOpen] = useState(false);
  const milestoneTitleId = useId();
  const activityPanelId = useId();
  const activityHeading = useRef(null);
  const overview = useRef(null);
  const milestones = !detail.learningContract && learning.state?.lessonCoverage.eligibleActivities > 0
    ? detail.milestones.map((entry) => ({
      ...entry, activities: entry.activities.filter((activity) => activity.contentFingerprint),
    })).filter((entry) => entry.activities.length > 0)
    : detail.milestones;
  const activities = milestones.flatMap((milestone) => milestone.activities.map((activity) => ({ milestone, activity })));
  const selected = activities.find(({ activity }) => activity.id === selection.activityId);
  const resume = activities.find(({ activity }) => activity.id === learning.state?.resumeActivityId);
  const shouldResume = selection.awaitResume && !!learning.state;
  const fallback = resume ?? activities.find(({ milestone }) => milestone.id === selection.milestoneId) ?? activities[0];
  const current = shouldResume ? resume ?? selected ?? fallback : selected ?? fallback;
  const { milestone, activity } = current;
  if (shouldResume || selection.activityId !== activity.id || selection.milestoneId !== milestone.id) {
    setSelection({ milestoneId: milestone.id, activityId: activity.id,
      awaitResume: selection.awaitResume && !learning.state });
  }

  const index = activities.indexOf(current);
  const previous = activities[index - 1];
  const next = activities[index + 1];

  function select(target, { focus = false, save = true } = {}) {
    if (!target) return;
    setSelection({ milestoneId: target.milestone.id, activityId: target.activity.id, awaitResume: false });
    if (focus) activityHeading.current?.focus();
    if (save && target.activity.id !== activity.id) learning.savePosition(target.activity);
  }

  function navigateReflection(id) {
    setReflectionOpen(false);
    const destination = activities.find(({ activity: target }) => target.id === id);
    if (destination) select(destination, { focus: true });
    else overview.current?.focus();
  }

  return (
    <div className={styles.lesson}>
      <div ref={overview} tabIndex={-1}>
        <LearningStatePanel learning={learning} fingerprintStatus={detail.fingerprintStatus}
          activities={activities} current={current}
          onResume={(target) => select(target, { focus: true, save: false })}
          onRecommended={(target) => select(target, { focus: true })} />
      </div>
      {detail.fingerprintStatus === "valid" && <LessonReflection detail={detail} learning={learning}
        open={reflectionOpen} onToggle={() => setReflectionOpen((value) => !value)} onNavigate={navigateReflection} />}
      <nav className={styles.situations} aria-label="Tình huống">
        <p className={styles.label} aria-hidden="true">Tình huống</p>
        <ol className={styles.choices}>
          {milestones.map((entry) => (
            <li key={entry.id}>
              <Button size="sm" variant={entry.id === milestone.id ? "primary" : "outline"}
                aria-current={entry.id === milestone.id ? "true" : undefined}
                aria-controls={activityPanelId}
                onClick={() => {
                  if (entry.id !== milestone.id) select({ milestone: entry, activity: entry.activities[0] });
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
                    onClick={() => select({ milestone, activity: entry })}>
                    {entry.id === activity.id && <span aria-hidden="true">✓</span>}
                    {roleLabels[entry.role]}
                    {milestone.activities.filter(({ role }) => role === entry.role).length > 1 && ` ${position + 1}`}
                  </Button>
                </li>
              ))}
            </ol>
          </nav>
        </div>

        {activity.role !== "PRACTICE" && <fieldset className={styles.languages}>
          <legend className={styles.label}>Bản dịch</legend>
          <Button size="sm" variant={english ? "primary" : "outline"}
            aria-pressed={english} onClick={() => setEnglish((value) => !value)}>Tiếng Anh</Button>
          <Button size="sm" variant={vietnamese ? "primary" : "outline"}
            aria-pressed={vietnamese} onClick={() => setVietnamese((value) => !value)}>Tiếng Việt</Button>
        </fieldset>}

        {activity.role === "VOCABULARY" && (
          <div className={styles.inlineControls}>
            <Button size="sm" variant="outline" aria-pressed={recall} onClick={() => setRecall((value) => !value)}>
              Luyện nhớ từ vựng
            </Button>
          </div>
        )}
        <div id={activityPanelId} className={styles.activity}>
          {activity.role === "PRACTICE" ? (
            <PracticePlayer key={activity.id} detail={detail} activity={activity} learning={learning} onNavigate={navigateReflection} />
          ) : activity.role === "VOCABULARY" && recall ? (
            <VocabularyRecall key={activity.id + ":" + (activity.contentFingerprint ?? JSON.stringify(activity.content))}
              resources={activity.content} english={english} vietnamese={vietnamese} />
          ) : activity.content.map(({ id, title, text }) => (
            <article key={id} className={styles.resource}>
              <h3>{title}</h3>
              {activity.role === "CONTEXT"
                ? <Transcript text={text} english={english} vietnamese={vietnamese} />
                : <Vocabulary text={text} english={english} vietnamese={vietnamese} />}
            </article>
          ))}
        </div>

        <ActivityCredit learning={learning} current={current} />
        <nav className={styles.steps} aria-label="Điều hướng hoạt động">
          <Button variant="outline" disabled={!previous} onClick={() => select(previous, { focus: true })}>
            <span aria-hidden="true">←</span> Hoạt động trước
          </Button>
          <Button disabled={!next} onClick={() => select(next, { focus: true })}>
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
