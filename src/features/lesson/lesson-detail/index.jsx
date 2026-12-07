import { useParams } from "react-router-dom";
import classNames from "classnames/bind";

import useLessonDetail from "./hooks/useLessonDetail";

import LessonHeader from "./components/LessonHeader/LessonHeader";
import LessonItemRenderer from "./components/LessonItemRenderer/LessonItemRenderer";
import StructuredLesson from "./components/StructuredLesson/StructuredLesson";
import LessonNavigation from "./components/LessonNavigation/LessonNavigation";
import CompleteLessonButton from "../lesson-complete/components/CompleteLessonButton";

import ResourceState from "@/shared/ui/state/ResourceState";
import { Button } from "@/shared/ui/components/button";
import { UNAVAILABLE_LESSON_CONTENT } from "./services/lesson-content";

import styles from "./LessonDetail.module.scss";

const cx = classNames.bind(styles);

function LessonDetail() {
  const { courseId, lessonId } = useParams();

  const detail = useLessonDetail(courseId, lessonId);
  const { lesson, milestones, loading, error, refetch, scope } = detail;
  const scopeKey = JSON.stringify(scope.key);

  if (error?.code === UNAVAILABLE_LESSON_CONTENT) {
    return (
      <main className={cx("page")} lang="vi">
        <section className={cx("content")} aria-labelledby="lesson-unavailable">
          <h1 id="lesson-unavailable">Nội dung bài học hiện không khả dụng</h1>
          <p>Nội dung này chưa thể hiển thị. Bạn có thể tải lại bài học để thử lại.</p>
          <div><Button variant="outline" onClick={() => refetch()}>Tải lại bài học</Button></div>
        </section>
      </main>
    );
  }

  return (
    <ResourceState
      loading={loading}
      error={error}
      errorProps={{
        onRetry: refetch,
      }}
    >
      {lesson && (
        <main className={cx("page")} lang="vi">
          <LessonHeader lesson={lesson} />

          <section className={cx("content")}>
            {milestones ? (
              <StructuredLesson key={scopeKey} detail={detail} />
            ) : (
              <LessonItemRenderer
                courseId={courseId}
                lessonId={lesson.id}
                items={lesson.items}
              />
            )}
          </section>

          <section className={cx("actions")}>
            {!milestones && (
              <CompleteLessonButton
                key={scopeKey}
                courseId={courseId}
                lesson={lesson}
              />
            )}

            <LessonNavigation
              courseId={courseId}
              previousLessonId={lesson.previousLessonId}
              nextLessonId={lesson.nextLessonId}
            />
          </section>
        </main>
      )}
    </ResourceState>
  );
}

export default LessonDetail;
