import { useState } from "react";
import { Button } from "@/shared/ui/components/button";
import styles from "./StructuredLesson.module.scss";

function RecallCard({ entry, english, vietnamese }) {
  const [showEnglish, setShowEnglish] = useState(false);
  const [showVietnamese, setShowVietnamese] = useState(false);

  return (
    <div className={styles.recallCard}>
      <p lang="de" className={styles.german}>{entry.de}</p>
      <div className={styles.inlineControls}>
        {english && <Button size="sm" variant="outline" aria-pressed={showEnglish}
          onClick={() => setShowEnglish((shown) => !shown)}>Hiện nghĩa tiếng Anh</Button>}
        {vietnamese && <Button size="sm" variant="outline" aria-pressed={showVietnamese}
          onClick={() => setShowVietnamese((shown) => !shown)}>Hiện nghĩa tiếng Việt</Button>}
      </div>
      <div className={styles.translations} aria-live="polite">
        {english && showEnglish && <p lang="en">{entry.en}</p>}
        {vietnamese && showVietnamese && <p lang="vi">{entry.vi}</p>}
      </div>
    </div>
  );
}

export default function VocabularyRecall({ resources, english, vietnamese }) {
  const cards = resources.flatMap(({ id, title, text }) =>
    text.entries.map((entry, index) => ({ key: `${id}:${index}`, title, entry })));
  const [index, setIndex] = useState(0);
  const activeIndex = Math.min(index, cards.length - 1);
  const card = cards[activeIndex];
  return (
    <section className={styles.recall} aria-label="Thẻ luyện nhớ">
      <p className={styles.label} role="status">Thẻ {activeIndex + 1}/{cards.length} · {card.title}</p>
      <RecallCard key={card.key} entry={card.entry} english={english} vietnamese={vietnamese} />
      <div className={styles.inlineControls}>
        <Button size="sm" variant="outline" disabled={activeIndex === 0}
          onClick={() => setIndex(activeIndex - 1)}>Thẻ trước</Button>
        <Button size="sm" variant="outline" disabled={activeIndex === cards.length - 1}
          onClick={() => setIndex(activeIndex + 1)}>Thẻ tiếp theo</Button>
      </div>
    </section>
  );
}
