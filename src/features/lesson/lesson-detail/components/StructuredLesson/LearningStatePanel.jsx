import { useId } from "react";
import { Button } from "@/shared/ui/components/button";
import styles from "./StructuredLesson.module.scss";

const roleLabels = { CONTEXT: "Hội thoại", VOCABULARY: "Từ vựng", PRACTICE: "Luyện tập" };

function Coverage({ label, coverage }) {
  const { creditedActivities, eligibleActivities, coveragePercent } = coverage;
  return (
    <div className={styles.coverageMetric}>
      <span>{label}</span>
      <strong>{coveragePercent === null ? "Chưa áp dụng" : `${coveragePercent}%`}</strong>
      {coveragePercent !== null && (
        <progress aria-label={label} value={coveragePercent} max="100" />
      )}
      <span>{creditedActivities}/{eligibleActivities} hoạt động được xác nhận</span>
    </div>
  );
}

export function LearningStatePanel({ learning, fingerprintStatus, activities, current, onResume, onRecommended }) {
  const titleId = useId();
  const { state, loading, mismatch, unavailable, pending, notice } = learning;

  if (fingerprintStatus === "absent") return null;
  if (!state) {
    return (
      <section className={styles.learningSummary} aria-label="Tiến độ hoạt động hiện tại">
        <p role="status" className={styles.status}>
          {loading ? "Đang tải trạng thái học…" : mismatch ? "Nội dung và trạng thái học chưa khớp."
            : unavailable ? "Trạng thái học chưa khả dụng. Bạn vẫn có thể xem nội dung."
              : "Chưa có trạng thái học để hiển thị."}
        </p>
        {!loading && <Button size="sm" variant="outline" onClick={learning.retry}>Tải lại trạng thái học</Button>}
        {notice && <p className={styles.status} role="status">{notice.message}</p>}
      </section>
    );
  }

  const find = (id) => activities.find(({ activity }) => activity.id === id && activity.contentFingerprint);
  const saved = find(state.position.activityId);
  const resume = find(state.resumeActivityId);
  const recommended = find(state.recommendedNextActivityId);
  const currentCoverage = state.milestones.find(({ milestoneId }) => milestoneId === current.milestone.id)?.coverage;
  const synced = saved?.activity.id === current.activity.id;
  const positionPending = pending?.kind === "position";
  const positionMessage = positionPending
    ? pending.id === current.activity.id ? "Đang lưu vị trí…" : "Vị trí đang xem chưa được lưu. Một yêu cầu đang xử lý."
    : synced ? "Đã lưu vị trí đang xem." : "Vị trí đang xem chưa được lưu.";

  const activityLabel = (target) => `${target.milestone.title} · ${roleLabels[target.activity.role]}`;

  return (
    <section className={styles.learningSummary} aria-labelledby={titleId}>
      <h2 id={titleId}>Tiến độ hoạt động hiện tại</h2>
      <div className={styles.coverageMetrics}>
        <Coverage label="Bài học" coverage={state.lessonCoverage} />
        {currentCoverage && <Coverage label={current.milestone.title} coverage={currentCoverage} />}
      </div>
      {activities.some(({ activity }) => activity.role === "PRACTICE" && !activity.practice.available) && (
        <p className={styles.status}>{state.lessonCoverage.eligibleActivities}/{activities.length} hoạt động hiện đủ điều kiện tính tiến độ.</p>
      )}
      <div className={styles.stateActions}>
        <div>
          <p className={styles.label}>Vị trí đã lưu</p>
          <p className={styles.status}>{saved ? activityLabel(saved) : "Chưa có vị trí đã lưu"}</p>
          {resume && <Button size="sm" variant="outline" onClick={() => onResume(resume)}>Tiếp tục từ vị trí học</Button>}
        </div>
        <div>
          <p className={styles.label}>Gợi ý tiếp theo</p>
          <p className={styles.status}>{recommended ? activityLabel(recommended) : "Không có hoạt động được gợi ý"}</p>
          {recommended && (
            <Button size="sm" variant="outline" onClick={() => onRecommended(recommended)}>Mở hoạt động gợi ý</Button>
          )}
        </div>
      </div>
      {state.canWrite ? (
        <div className={styles.inlineControls}>
          <p role="status" className={styles.status}>{positionMessage}</p>
          {!!current.activity.contentFingerprint && !synced && (
            <Button size="sm" variant="outline" disabled={learning.busy}
              onClick={() => learning.savePosition(current.activity)}>Lưu vị trí</Button>
          )}
        </div>
      ) : (
        <p className={styles.status} role="status">Chế độ ôn tập chỉ đọc. Bạn có thể xem nội dung và luyện nhớ.</p>
      )}
      {notice?.kind === "position" && <p className={styles.status} role="status">{notice.message}</p>}
    </section>
  );
}

export function ActivityCredit({ learning, current }) {
  const { state, canWrite, pending, notice, busy } = learning;
  if (!state) return null;
  const credited = state.milestones.find(({ milestoneId }) => milestoneId === current.milestone.id)
    ?.activities.find(({ activityId }) => activityId === current.activity.id);
  if (!credited) return null;

  if (current.activity.role === "PRACTICE") {
    const message = credited.currentCredit ? "Đã đạt yêu cầu luyện tập ở phiên bản hiện tại."
      : credited.hasHistoricalCredit ? "Bạn đã đạt ở phiên bản trước của hoạt động này."
        : "Chưa đạt yêu cầu luyện tập ở phiên bản hiện tại.";
    return <p className={styles.status} role="status">{message}</p>;
  }

  const confirming = pending?.kind === "credit" && pending.id === current.activity.id;
  const message = confirming ? "Đang xác nhận hoạt động…" : credited.currentCredit ? "Đã xác nhận nội dung hiện tại."
    : credited.hasHistoricalCredit ? "Bạn đã xác nhận phiên bản trước. Nội dung hiện tại chưa được xác nhận."
      : "Hoạt động chưa được xác nhận.";
  return (
    <div className={styles.credit}>
      <p className={styles.status} role="status">{message}</p>
      {notice?.kind === "credit" && notice.id === current.activity.id && (
        <p className={styles.status} role="status">{notice.message}</p>
      )}
      {canWrite && !credited.currentCredit && (
        <Button disabled={busy} onClick={() => learning.confirmCredit(current.activity, credited)}>
          Xác nhận hoạt động
        </Button>
      )}
    </div>
  );
}
