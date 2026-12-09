import { useId, useState } from "react";
import { Button } from "@/shared/ui/components/button";
import usePractice from "../../hooks/usePractice";
import { PracticeReflection, ReflectionObservation } from "./LearningReflection";
import { finalStatus } from "../../services/practice.service";
import styles from "./StructuredLesson.module.scss";

const statusLabels = {
  OPEN: "Đang làm", PASSED: "Đạt", FAILED: "Chưa đạt", ABANDONED: "Đã bỏ lượt",
  STALE: "Phiên bản cũ",
};

function Timestamp({ value }) {
  return <time dateTime={value}>{new Intl.DateTimeFormat("vi", {
    dateStyle: "short", timeStyle: "short",
  }).format(new Date(value))}</time>;
}

function AttemptSummary({ summary }) {
  return (
    <div className={styles.practiceSummary}>
      <strong>{statusLabels[summary.status]}</strong>
      {summary.score !== null && (
        <span>{summary.score}/{summary.maxScore} điểm · Cần {summary.passingScore} điểm để đạt</span>
      )}
      <span>Bắt đầu <Timestamp value={summary.startedAt} /></span>
      <span>{summary.endedAt ? "Kết thúc" : "Cập nhật"} <Timestamp value={summary.endedAt ?? summary.updatedAt} /></span>
    </div>
  );
}

function PracticeQuestion({ question, answerId, onChoose, onCommand, editable, pending }) {
  const inputName = useId();
  const [hidden, setHidden] = useState({});
  const { evaluation, maxHintLevel, questionId, revealedHints, status } = question;
  const locked = status !== "UNANSWERED";
  const selected = evaluation?.selectedAnswerId ?? answerId;
  return (
    <div className={styles.practiceQuestion}>
      <fieldset className={styles.practiceOptions} disabled={!editable || locked || pending}>
        <legend>{question.prompt}</legend>
        {question.options.map((option) => (
          <label key={option.answerId}>
            <input type="radio" name={inputName} value={option.answerId} checked={selected === option.answerId}
              onChange={() => onChoose(option.answerId)} />
            <span>{option.text}</span>
          </label>
        ))}
      </fieldset>
      <div>
        <p role="status">{maxHintLevel === 0 ? "H0 · Chưa dùng gợi ý" : `Mức gợi ý cao nhất đã dùng · H${maxHintLevel}`}</p>
        {editable && !locked && <p>H4 tiết lộ đáp án đúng. Câu này sẽ được 0 điểm nếu bạn dùng H4.</p>}
        <div className={styles.inlineControls} aria-label="Gợi ý">
          {[1, 2, 3, 4].map((level) => {
            const revealed = revealedHints.some((hint) => hint.level === level);
            if (!revealed && (!editable || locked)) return null;
            return (
              <Button key={level} size="sm" variant="outline"
                aria-expanded={revealed ? !hidden[level] : undefined} disabled={pending && !revealed}
                onClick={() => revealed ? setHidden((previous) => ({ ...previous, [level]: !previous[level] }))
                  : onCommand("hint", { questionId, level })}>
                {revealed && (hidden[level] ? "Hiện " : "Ẩn ")}H{level}
              </Button>
            );
          })}
        </div>
        {revealedHints.filter(({ level }) => !hidden[level]).map(({ level, text }) => (
          <p key={level} className={styles.practiceFeedback}><strong>H{level}</strong> {text}</p>
        ))}
      </div>
      {evaluation && (
        <div role="status" className={styles.practiceFeedback}>
          <strong>{evaluation.correct ? "Đúng" : "Chưa đúng"} · {evaluation.earnedPoints}/1 điểm</strong>
          <p>{evaluation.feedback}</p>
          <p>{evaluation.explanation}</p>
          <p><ReflectionObservation fact={{ questionId, status, correct: evaluation.correct,
            maxHintLevel: evaluation.maxHintLevel, earnedPoints: evaluation.earnedPoints }} /></p>
          <small>Đã đánh giá <Timestamp value={evaluation.evaluatedAt} /></small>
        </div>
      )}
      {status === "UNANSWERED_FINAL" && <p>Chưa trả lời · 0/1 điểm</p>}
      {editable && !locked && (
        <div><Button disabled={pending || !selected} onClick={() => onCommand("answer", { questionId, answerId: selected })}>
          Gửi câu trả lời
        </Button></div>
      )}
    </div>
  );
}

function AttemptQuestions({ attempt, editable = false, pending = false, requireConfirmation = false, onCommand }) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [drafts, setDrafts] = useState({});
  const [confirmation, setConfirmation] = useState(null);
  if (!attempt) return null;
  const questions = attempt.questions;
  if (!questions) return <p>Chỉ có thể xem tóm tắt của lượt làm này.</p>;

  const question = questions[selectedIndex];
  const unanswered = questions.filter(({ status }) => status === "UNANSWERED").length;
  const meaningful = questions.some(({ status, maxHintLevel, questionId }) =>
    status === "EVALUATED" || maxHintLevel > 0 || drafts[questionId]);
  const confirmationKind = confirmation;

  return (
    <>
      <nav className={styles.inlineControls} aria-label="Chọn câu hỏi">
        {questions.map(({ questionId, status }, index) => (
          <Button key={questionId} size="sm" variant={selectedIndex === index ? "primary" : "outline"}
            aria-current={selectedIndex === index ? "step" : undefined} onClick={() => setSelectedIndex(index)}>
            Câu {index + 1}{status === "EVALUATED" && " · Đã trả lời"}
          </Button>
        ))}
      </nav>
      <PracticeQuestion key={question.questionId} question={question} editable={editable} pending={pending}
        answerId={drafts[question.questionId]} onChoose={(id) => setDrafts((previous) => ({ ...previous, [question.questionId]: id }))}
        onCommand={onCommand} />
      {editable && (
        <>
          <div className={styles.inlineControls}>
            <Button disabled={pending || confirmationKind === "finalize"} onClick={() => unanswered || requireConfirmation
              ? setConfirmation("finalize") : onCommand("finalize", { allowUnanswered: false })}>Nộp bài</Button>
            <Button variant="outline" disabled={pending || confirmationKind === "abandon"}
              onClick={() => meaningful ? setConfirmation("abandon") : onCommand("abandon")}>Bỏ lượt làm</Button>
          </div>
          {confirmationKind && (
            <div className={styles.practiceFeedback} role="group" aria-label="Xác nhận thay đổi lượt làm">
              <p role="status">{confirmationKind === "finalize"
                ? (unanswered ? `Còn ${unanswered} câu chưa trả lời. Các câu này được 0 điểm và bài vẫn tính trên 3 điểm.`
                  : "Máy chủ yêu cầu xác nhận nộp bài khi còn câu chưa trả lời. Các câu này được 0 điểm.")
                : "Xác nhận kết thúc lượt làm đang dở. Bạn có thể xem lại lượt này trong lịch sử."}</p>
              <div className={styles.inlineControls}>
                <Button disabled={pending} onClick={() => {
                  onCommand(confirmationKind, confirmationKind === "finalize" ? { allowUnanswered: true } : {});
                  setConfirmation(null);
                }}>{confirmationKind === "finalize" ? "Xác nhận nộp bài" : "Xác nhận bỏ lượt"}</Button>
                <Button variant="outline" onClick={() => setConfirmation(null)}>Tiếp tục làm</Button>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}

function PracticeHistory({ practice, reviewId, onReview }) {
  if (reviewId) {
    return (
      <section className={styles.practiceHistory} aria-label="Xem lại lượt làm">
        <h4>Xem lại lượt làm</h4>
        <p>Lượt đang xem trong lịch sử</p>
        <div><Button size="sm" variant="outline" onClick={() => onReview(null)}>Về lịch sử</Button></div>
        {practice.review ? <>
          <AttemptSummary summary={practice.review.summary} />
          <AttemptQuestions key={reviewId + practice.review.disclosure} attempt={practice.review} />
        </> : <p role="status">{practice.reviewError ? "Lượt làm hiện không thể xem lại." : "Đang tải lượt làm…"}</p>}
      </section>
    );
  }
  const entries = new Map();
  for (const page of practice.history?.pages ?? []) {
    for (const entry of page.items) if (!entries.has(entry.attemptId)) entries.set(entry.attemptId, entry);
  }
  return (
    <section className={styles.practiceHistory} aria-label="Lịch sử luyện tập">
      <h4>Lịch sử luyện tập</h4>
      {practice.historyError && (
        <>
          <p role="status">{practice.cursorInvalid ? "Trang lịch sử đã hết hiệu lực." : "Chưa tải được lịch sử."}</p>
          <div><Button variant="outline" onClick={practice.resetHistory}>Tải lại trang đầu</Button></div>
        </>
      )}
      {!practice.history && !practice.historyError && <p role="status">Đang tải lịch sử…</p>}
      {practice.history && !entries.size && <p>Chưa có lượt làm nào.</p>}
      {entries.size > 0 && (
        <ol className={styles.practiceHistoryList}>
          {[...entries.values()].map((entry) => (
            <li key={entry.attemptId}>
              <AttemptSummary summary={entry} />
              <Button size="sm" variant="outline" onClick={() => onReview(entry.attemptId)}>Xem lại</Button>
            </li>
          ))}
        </ol>
      )}
      {practice.more && !practice.historyError && (
        <div><Button variant="outline" disabled={practice.loadingMore} onClick={practice.more}>
          {practice.loadingMore ? "Đang tải…" : "Tải thêm"}
        </Button></div>
      )}
    </section>
  );
}

export default function PracticePlayer({ detail, activity, learning, onNavigate }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reviewId, setReviewId] = useState(null);
  const practice = usePractice({ detail, activity, learning, historyOpen, reviewId });
  const { active, definition, canWrite, notice, busy } = practice;
  const open = active?.summary.status === "OPEN";
  const resumable = !!definition?.openAttemptId && definition.openAttemptId !== active?.summary.attemptId;
  return (
    <article className={styles.resource}>
      <h3>{activity.title}</h3>
      <p>Luyện tập với 3 câu trắc nghiệm. Đạt từ 2 điểm để được ghi nhận hoạt động.</p>
      {!activity.practice.available && <p role="status">Hoạt động luyện tập hiện không khả dụng.</p>}
      {definition && !canWrite && <p role="status">Chế độ ôn tập chỉ đọc.</p>}
      {activity.practice.available && !definition && !practice.error && <p role="status">Đang kiểm tra trạng thái luyện tập…</p>}
      {practice.error && (
        <div className={styles.practiceFeedback}>
          <p role="status">Không thể tải lượt luyện tập hiện tại.</p>
          <Button variant="outline" onClick={practice.refresh}>Tải lại luyện tập</Button>
        </div>
      )}
      {practice.pending && <p role="status">Đang kiểm tra thay đổi với máy chủ…</p>}
      {notice && <p role="status">{notice.message}</p>}
      {practice.obsoleteIntent && !practice.pending && (
        <div className={styles.practiceFeedback}>
          <p>Một yêu cầu chưa xác nhận thuộc phiên bản trước của hoạt động.</p>
          <Button variant="outline" onClick={practice.dismissObsolete}>Đóng yêu cầu cũ</Button>
        </div>
      )}
      {practice.canRecover && !practice.pending && (
        <div className={styles.inlineControls}>
          <Button variant="outline" onClick={() => practice.recover("read")}>Kiểm tra kết quả</Button>
          {practice.canReplay && <Button onClick={() => practice.recover("write")}>Thử lại yêu cầu</Button>}
        </div>
      )}
      {active && finalStatus(active.summary.status) && !reviewId && (
        <PracticeReflection detail={detail} learning={learning} activity={activity} viewedId={active.summary.attemptId}
          onNavigate={onNavigate} onReview={(id) => { setHistoryOpen(true); setReviewId(id); }} />
      )}
      <div className={styles.inlineControls}>
        {resumable && <Button disabled={busy} onClick={practice.resume}>Tiếp tục lượt làm</Button>}
        {definition && canWrite && !definition.openAttemptId && !open && (
          <Button disabled={busy} onClick={() => practice.submit("start")}>{active ? "Làm lại" : "Bắt đầu luyện tập"}</Button>
        )}
        <Button variant="outline" disabled={!learning.confirmed} aria-expanded={historyOpen} onClick={() => {
          setHistoryOpen((value) => !value);
          setReviewId(null);
        }}>Lịch sử lượt làm</Button>
      </div>
      {practice.activeId && (
        <section className={styles.practiceHistory} aria-label="Lượt luyện tập hiện tại">
          {active && <AttemptSummary summary={active.summary} />}
          <AttemptQuestions key={practice.activeId} attempt={active} pending={busy}
            editable={open && canWrite && active.canWrite} requireConfirmation={notice?.code === 6025}
            onCommand={practice.submit} />
        </section>
      )}
      {historyOpen && learning.confirmed && <PracticeHistory practice={practice} reviewId={reviewId} onReview={setReviewId} />}
    </article>
  );
}
