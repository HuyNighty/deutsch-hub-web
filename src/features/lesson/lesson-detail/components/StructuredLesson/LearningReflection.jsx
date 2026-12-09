import { useId } from "react";
import { Button } from "@/shared/ui/components/button";
import useLearningReflection from "../../hooks/useLearningReflection";
import { classifyReflectionFact, reflectionRecommendations } from "../../services/reflection-rules";
import styles from "./StructuredLesson.module.scss";

const observation = {
  EV01: "Đúng khi tự trả lời",
  EV02: "Đúng sau khi dùng gợi ý",
  EV03: "Đã xem đáp án trước khi trả lời",
  EV04: "Câu trả lời chưa đúng",
  EV05: "Chưa trả lời khi nộp bài",
};
const roles = { CONTEXT: "Hội thoại", VOCABULARY: "Từ vựng", PRACTICE: "Luyện tập" };
const when = new Intl.DateTimeFormat("vi", { dateStyle: "short", timeStyle: "short" });

export function ReflectionObservation({ fact, details = false }) {
  const category = classifyReflectionFact(fact);
  if (!category) return null;
  return (
    <span>
      {observation[category]}
      {category === "EV03" && (fact.correct ? " · Trả lời đúng" : " · Trả lời chưa đúng")}
      {details && <> · {fact.maxHintLevel === 0 ? "Không dùng gợi ý" : `Gợi ý mức ${fact.maxHintLevel}`} · {fact.earnedPoints}/1 điểm</>}
    </span>
  );
}

function ReflectionStatus({ result }) {
  if (result.status === "loading") return <p role="status">Đang tải dữ liệu nhìn lại…</p>;
  return (
    <div>
      <p role="status">{result.status === "unsupported" ? "Máy chủ chưa hỗ trợ phần nhìn lại."
        : "Hiện không thể xem dữ liệu nhìn lại."}</p>
      {result.retry && <Button size="sm" variant="outline" onClick={result.retry}>Tải lại phần nhìn lại</Button>}
    </div>
  );
}

function Summary({ summary }) {
  return (
    <span>
      {summary.status === "PASSED" ? "Đạt" : "Chưa đạt"} · {summary.score}/{summary.maxScore} điểm ·{" "}
      <time dateTime={summary.endedAt}>{when.format(new Date(summary.endedAt))}</time>
    </span>
  );
}

function PracticeEvidence({ practice, credit, viewedId, onReview }) {
  const latest = practice.latestCompatible;
  return (
    <>
      {!practice.available ? <p>Luyện tập hiện không khả dụng.</p>
        : !latest ? <p>Chưa có lượt nộp phù hợp để nhìn lại.</p>
          : <p>Lượt nộp phù hợp gần nhất · <Summary summary={latest.summary} /></p>}
      {credit?.currentCredit ? <p>Ghi nhận đạt của hoạt động hiện tại vẫn có hiệu lực.</p>
        : credit?.hasHistoricalCredit ? <p>Hoạt động đã được ghi nhận ở phiên bản trước.</p> : null}
      {viewedId && latest && viewedId !== latest.summary.attemptId && <p>Bạn đang xem một lượt khác với lượt nộp phù hợp gần nhất.</p>}
      {latest?.disclosure === "RECEIPT" && <p>Phần nhìn lại chỉ có tóm tắt của lượt này.</p>}
      {latest?.disclosure === "FULL" && (
        <details>
          <summary>Nhìn lại từng câu</summary>
          <ol className={styles.reflectionList}>
            {latest.evidence.map((fact) => <li key={fact.questionId}><ReflectionObservation fact={fact} details /></li>)}
          </ol>
          {onReview && <Button size="sm" variant="outline" onClick={() => onReview(latest.summary.attemptId)}>Xem lại câu hỏi</Button>}
        </details>
      )}
    </>
  );
}

function Recommendations({ data, milestones, activityId, onNavigate }) {
  const recommendations = reflectionRecommendations(data, milestones, activityId);
  if (!recommendations.length) return null;
  const activities = new Map(milestones.flatMap((m) => m.activities.map((activity) => [activity.id, m.title])));
  return (
    <div>
      <p>Gợi ý nếu bạn muốn học tiếp</p>
      <ul className={styles.reflectionList}>
        {recommendations.map((item) => (
          <li key={item.activityId ?? "overview"}>
            <Button size="sm" variant="outline" onClick={() => onNavigate(item.activityId)}>
              {item.label} · {item.activityId ? `${roles[item.role]} — ${activities.get(item.activityId)}` : "Tổng quan bài học"}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PracticeReflection({ detail, learning, activity, viewedId, onReview, onNavigate }) {
  const result = useLearningReflection(detail, learning, true);
  const group = result.data?.milestones.find(({ practices }) => practices.some((p) => p.activityId === activity.id));
  const practice = group?.practices.find((p) => p.activityId === activity.id);
  const credit = result.data?.learningState.milestones.find((m) => m.milestoneId === group?.milestoneId)
    ?.activities.find((a) => a.activityId === activity.id);
  return (
    <section className={styles.reflection} aria-label="Nhìn lại lượt luyện tập">
      <h4>Nhìn lại lượt luyện tập</h4>
      {practice ? <>
        <PracticeEvidence practice={practice} credit={credit} viewedId={viewedId} onReview={onReview} />
        <Recommendations data={result.data} milestones={detail.milestones} activityId={activity.id} onNavigate={onNavigate} />
      </> : <ReflectionStatus result={result} />}
    </section>
  );
}

export function LessonReflection({ detail, learning, open, onToggle, onNavigate }) {
  const id = useId();
  const result = useLearningReflection(detail, learning, open);
  const data = result.data;
  return (
    <div className={styles.reflection}>
      <div><Button size="sm" variant="outline" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        {open ? "Đóng phần nhìn lại" : "Nhìn lại bài học"}
      </Button></div>
      {open && <section id={id} className={styles.practiceSummary} aria-label="Nhìn lại bài học">
        {data ? <>
          <p>{data.learningState.lessonCoverage.creditedActivities}/{data.learningState.lessonCoverage.eligibleActivities} hoạt động đủ điều kiện đã được ghi nhận
            {data.learningState.lessonCoverage.coveragePercent !== null && ` · ${data.learningState.lessonCoverage.coveragePercent}%`}.
            Đây là mức ghi nhận hoạt động của bài học, tách biệt với hoàn thành khóa học.</p>
          {detail.milestones.map(({ id: milestoneId, title, activities }, index) => (
            <section key={milestoneId} className={styles.practiceSummary}>
              <h3>{title}</h3>
              <ul className={styles.reflectionList}>
                {activities.map((activity) => {
                  const credit = data.learningState.milestones[index].activities.find((a) => a.activityId === activity.id);
                  const practice = data.milestones[index].practices.find((p) => p.activityId === activity.id);
                  return <li key={activity.id}>
                    <strong>{roles[activity.role]}</strong>
                    {practice ? <>
                      <PracticeEvidence practice={practice} credit={credit} />
                      {practice.recentFinalized.length > 0 &&
                        <details>
                          <summary>Lượt nộp gần đây</summary>
                          <ul className={styles.reflectionList}>{practice.recentFinalized.map((summary) =>
                            <li key={summary.attemptId}><Summary summary={summary} /></li>)}</ul>
                        </details>}
                    </> : <span> · {credit?.currentCredit ? "Đã xác nhận" : "Chưa có xác nhận hiện tại"}</span>}
                  </li>;
                })}
              </ul>
            </section>
          ))}
          <Recommendations data={data} milestones={detail.milestones} onNavigate={onNavigate} />
        </> : <ReflectionStatus result={result} />}
      </section>}
    </div>
  );
}
