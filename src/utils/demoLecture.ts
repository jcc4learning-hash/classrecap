import type { LectureSession } from '../types/lecture';

/**
 * 產生一段輕量可播放的 WAV 音訊（柔和鋼琴和弦頻率提示音，全長 180 秒），
 * 讓使用者不須上傳真實錄音檔也能測試播放器跳轉、倍速與自動捲動高亮。
 */
export function createSynthesizedDemoAudioBlob(durationSeconds = 180): Blob {
  const sampleRate = 8000;
  const numSamples = sampleRate * durationSeconds;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Subtle ambient chord pulses every few seconds so playback is audible but gentle
  const freqs = [261.63, 329.63, 392.0, 440.0];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const pulse = Math.max(0, 1 - ((t % 6) / 1.5));
    const freq = freqs[Math.floor(t / 6) % freqs.length];
    const sample = Math.sin(2 * Math.PI * freq * t) * 0.08 * pulse;
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function createDemoLectureSession(): LectureSession {
  const now = Date.now();
  return {
    id: 'demo-cognitive-learning-2026',
    title: '【範例課程】認知心理學與學習科學：工作記憶與刻意練習',
    fileName: '認知心理學第三講_範例音檔.wav',
    fileSize: 2_880_044,
    mimeType: 'audio/wav',
    durationSeconds: 180,
    createdAt: now - 3600_000,
    updatedAt: now,
    processingStrategy:
      '採用伺服器端音訊串流分片（每 10 分鐘一段、前後重疊 15 秒）搭配 Gemini Files API 狀態輪詢，每段轉錄完成即寫入瀏覽器 IndexedDB。',
    status: 'completed',
    stageLabel: '全部分析完成',
    uploadPercent: 100,
    isDemo: true,
    analysisBasis: {
      summaryCompletedSegments: 1,
      quizCompletedSegments: 1,
      criticalThinkingCompletedSegments: 1,
    },
    segments: [
      {
        index: 0,
        startSeconds: 0,
        endSeconds: 180,
        fetchStartSeconds: 0,
        fetchEndSeconds: 180,
        status: 'done',
        durationMs: 4200,
        utterances: [],
      },
    ],
    transcript: [
      {
        id: 'demo-u1',
        startSeconds: 4,
        speaker: '老師',
        topic: '工作記憶的容量限制與組塊效應',
        text: '各位同學早安，今天這堂課我們要討論一個大家在讀書時常遇到的痛點：為什麼剛背起來的專有名詞，五分鐘後就忘記了？關鍵就在於「工作記憶（Working Memory）」的有限容量。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u2',
        startSeconds: 22,
        speaker: '老師',
        topic: '工作記憶的容量限制與組塊效應',
        text: '早期的米勒定律說人類一次能記 7 加減 2 個項目，但近代研究例如 Cowan 的模型指出，在沒有覆誦協助的情況下，真正穩定的容量其實只有大約 4 個「組塊（Chunk）」。這題期中考一定會考，請大家畫星號。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u3',
        startSeconds: 45,
        speaker: '學生A',
        topic: '工作記憶的容量限制與組塊效應',
        text: '老師，那如果一個組塊裡面可以塞很多相關知識，是不是代表透過先備知識把零碎資料打包，就能突破容量限制？',
        segmentIndex: 0,
      },
      {
        id: 'demo-u4',
        startSeconds: 58,
        speaker: '老師',
        topic: '工作記憶的容量限制與組塊效應',
        text: '講得非常好！組塊的「數量」上限很難改變，但單一組塊的「資訊密度」可以透過長期記憶的基模（Schema）大幅提升，這就是專家與初學者解題速度差距的核心。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u5',
        startSeconds: 82,
        speaker: '老師',
        topic: '主動提取練習與遺忘曲線',
        text: '接下來進入第二個重點：不要把「反覆重讀筆記」當成有效學習。重讀會製造「流暢性錯覺（Illusion of Fluency）」，讓你以為自己懂了。真正有效的是「主動提取練習（Retrieval Practice）」，也就是闔上書本強迫大腦把答案想出來。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u6',
        startSeconds: 108,
        speaker: '學生B',
        topic: '主動提取練習與遺忘曲線',
        text: '請問老師，那提取失敗、完全想不起來的時候，會不會反而浪費時間？',
        segmentIndex: 0,
      },
      {
        id: 'demo-u7',
        startSeconds: 120,
        speaker: '未辨識',
        topic: '主動提取練習與遺忘曲線',
        text: '我也有同樣疑問，有時候自己考自己挫折感很重。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u8',
        startSeconds: 132,
        speaker: '老師',
        topic: '主動提取練習與遺忘曲線',
        text: '問到核心了！研究發現，即使提取失敗，只要隨後立刻獲得正確回饋，這種「有意義的困難（Desirable Difficulty）」反而會在大腦留下更強的檢索路徑。',
        segmentIndex: 0,
      },
      {
        id: 'demo-u9',
        startSeconds: 156,
        speaker: '老師',
        topic: '課後作業與下週討論預告',
        text: '最後提醒大家，下週三前請在課程平台繳交一份 500 字的學習策略反思報告，挑一個你這學期最常卡關的科目，設計一套結合「間隔重複」與「自我測驗」的複習計畫。',
        segmentIndex: 0,
      },
    ],
    summary: {
      oneSentenceSummary:
        '人類工作記憶容量極為有限（約 4 個組塊），高效學習必須靠「知識組塊化」與「主動提取練習」克服流暢性錯覺。',
      outline: [
        {
          topic: '工作記憶的容量限制與組塊效應',
          startSeconds: 4,
          summary: '比較米勒 7±2 與近代 Cowan 約 4 個組塊的容量限制，說明如何以先備知識提升單一組塊密度。',
        },
        {
          topic: '主動提取練習與遺忘曲線',
          startSeconds: 82,
          summary: '拆解反覆重讀帶來的流暢性錯覺，強調提取練習與「有意義的困難」如何強化長期記憶連結。',
        },
        {
          topic: '課後作業與下週討論預告',
          startSeconds: 156,
          summary: '說明下週三繳交 500 字學習策略反思報告的格式與要求。',
        },
      ],
      keyPoints: [
        {
          point: '工作記憶無覆誦輔助時的穩定容量約為 4 個組塊（Cowan 模型），而非單純的 7±2 固定數字。',
          startSeconds: 22,
        },
        {
          point: '專家與初學者的差異不在於工作記憶格數較多，而在於能利用長期記憶基模（Schema）將大量概念壓縮進單一組塊。',
          startSeconds: 58,
        },
        {
          point: '反覆重讀畫線容易產生「流暢性錯覺」，應改採闔書自我測驗的「主動提取練習」。',
          startSeconds: 82,
        },
        {
          point: '提取失敗後立即對照正確回饋，屬於「有意義的困難」，能顯著加深後續提取線索。',
          startSeconds: 132,
        },
      ],
      glossary: [
        {
          term: '組塊（Chunking）',
          definition: '將多個零碎資訊依據意義或結構整合成單一心理表徵單位，藉此在有限的工作記憶中處理更多內容。',
          startSeconds: 22,
        },
        {
          term: '流暢性錯覺（Illusion of Fluency）',
          definition: '因反覆閱讀教材而覺得文字很熟悉，誤以為自己已經理解並能應用，實際上卻無法獨立回憶。',
          startSeconds: 82,
        },
        {
          term: '有意義的困難（Desirable Difficulty）',
          definition: '學習過程中刻意引入適度的認知挑戰（如延遲複習、提取測驗），短期看似變慢，長期卻能顯著提升保留率。',
          startSeconds: 132,
        },
      ],
      teacherReminders: [
        {
          text: 'Cowan 的工作記憶約 4 個組塊模型與組塊效應，期中考一定會考。',
          category: '這會考',
          startSeconds: 22,
        },
        {
          text: '不要只靠反覆重讀筆記複習，務必加入自我測驗與即時回饋。',
          category: '很重要',
          startSeconds: 82,
        },
      ],
      actionItems: [
        {
          task: '撰寫 500 字學習策略反思報告（針對一門最常卡關的科目設計間隔重複＋自我測驗計畫）',
          deadline: '下週三前於課程平台繳交',
          startSeconds: 156,
        },
      ],
      generatedAt: now,
    },
    quiz: {
      count: 5,
      difficulty: '進階',
      generatedAt: now,
      attempts: {},
      wrongIds: [],
      questions: [
        {
          id: 'demo-q1',
          type: 'single_choice',
          difficulty: '基礎',
          conceptTag: '工作記憶容量',
          question: '根據課堂中老師提到近代 Cowan 研究（且強調期中考必考），人類在沒有覆誦協助下，工作記憶的穩定容量約為多少？',
          options: [
            '約 4 個組塊（Chunk）',
            '固定 7 加減 2 個獨立單字',
            '無限容量，僅受限於注意力時間',
            '約 12 個組塊',
          ],
          correctAnswer: '約 4 個組塊（Chunk）',
          explanation: '老師特別指出早期米勒定律為 7±2，但近代 Cowan 模型修正為在無覆誦協助下約 4 個組塊，並提醒此觀念期中考必考。',
          startSeconds: 22,
        },
        {
          id: 'demo-q2',
          type: 'multiple_choice',
          difficulty: '進階',
          conceptTag: '流暢性錯覺與提取練習',
          question: '下列關於「反覆重讀」與「主動提取練習」的敘述，哪些符合本堂課內容？（複選）',
          options: [
            '反覆重讀容易讓人產生已經學會的流暢性錯覺',
            '提取失敗只要沒有立刻放棄並獲得正確回饋，仍有助於加深記憶路徑',
            '只要一直畫重點重讀，長期記憶效果就一定比自我測驗好',
            '專家能透過基模提高單一組塊的資訊密度',
          ],
          correctAnswer: [
            '反覆重讀容易讓人產生已經學會的流暢性錯覺',
            '提取失敗只要沒有立刻放棄並獲得正確回饋，仍有助於加深記憶路徑',
            '專家能透過基模提高單一組塊的資訊密度',
          ],
          explanation: '畫重點重讀容易形成流暢性錯覺，真正強化長期保留的是主動提取與基模組塊化。',
          startSeconds: 82,
        },
        {
          id: 'demo-q3',
          type: 'fill_blank',
          difficulty: '基礎',
          conceptTag: '有意義的困難',
          question: '老師指出，提取測驗雖然過程中有挫折感，但只要隨後給予正確回饋，這種學習上的挑戰稱為「________」（四到六字中文名詞）。',
          correctAnswer: '有意義的困難',
          explanation: '對應名詞為「有意義的困難（Desirable Difficulty）」，短期較費力但能大幅強化檢索路徑。',
          startSeconds: 132,
        },
        {
          id: 'demo-q4',
          type: 'short_answer',
          difficulty: '進階',
          conceptTag: '組塊與先備知識',
          question: '為什麼專家的工作記憶格數跟一般人差不多，解題時卻能一次處理大量資訊？請用本堂課概念說明。',
          correctAnswer: '因為專家擁有豐富的長期記憶基模（Schema），能將大量相關概念打包進單一個組塊（Chunk）中，大幅提高每個組塊的資訊密度，而不必增加組塊數量。',
          explanation: '關鍵在於區分「組塊數量上限（約 4 個）」與「單一組塊資訊密度（靠基模提升）」。',
          startSeconds: 58,
        },
        {
          id: 'demo-q5',
          type: 'scenario',
          difficulty: '困難',
          conceptTag: '流暢性錯覺與提取練習',
          question: '情境題：小華考前把微積分課本與筆記從頭到尾重讀了五遍，覺得每個公式都很熟，結果進考場卻寫不出步驟。請診斷他的問題並設計一套符合本堂課原則的修正方案。',
          correctAnswer: '小華陷入了反覆重讀造成的「流暢性錯覺」，誤把閱讀時的熟悉感當成提取能力。應改採「主動提取練習」：闔上課本默寫公式推導與代表題型，並針對寫錯或卡住的地方即時對照回饋，結合間隔重複逐步建立長期記憶基模。',
          explanation: '結合「流暢性錯覺」診斷原因，並以「主動提取 + 即時回饋 + 間隔重複」提出具體替代作法。',
          startSeconds: 82,
        },
      ],
      flashcards: [
        {
          id: 'demo-fc1',
          front: 'Cowan 模型估計的工作記憶容量上限是多少？',
          back: '在沒有覆誦協助下，約為 4 個組塊（Chunk）。',
          conceptTag: '工作記憶容量',
          startSeconds: 22,
        },
        {
          id: 'demo-fc2',
          front: '什麼是「流暢性錯覺（Illusion of Fluency）」？',
          back: '因反覆重讀產生文字熟悉感，誤以為自己已經精通，卻在考試提取時卡住的現象。',
          conceptTag: '流暢性錯覺與提取練習',
          startSeconds: 82,
        },
        {
          id: 'demo-fc3',
          front: '提取失敗時，為什麼對學習仍有幫助？',
          back: '若能搭配即時正確回饋，失敗的提取嘗試屬於「有意義的困難」，會強化後續的記憶檢索線索。',
          conceptTag: '有意義的困難',
          startSeconds: 132,
        },
        {
          id: 'demo-fc4',
          front: '如何讓一個記憶組塊（Chunk）裝進更多資訊？',
          back: '透過長期記憶中的「基模（Schema）」將零散概念建立關聯並壓縮打包。',
          conceptTag: '組塊與先備知識',
          startSeconds: 58,
        },
      ],
    },
    criticalThinking: {
      honestyDisclaimer:
        '本批判性分析嚴格依據本堂課錄音發言脈絡推演。其中關於「工作記憶容量確切數字」與「提取失敗適用情境」在心理學界仍依實驗任務與年齡層而有差異，不代表所有學習情境皆呈單一結論。',
      assumptions: [
        {
          statement: '只要改採主動提取練習與自我測驗，學習保留率就會優於反覆重讀。',
          implicitAssumption:
            '此說法隱含了「學習者已經具備基本解碼與初步理解能力」的前提；若材料完全超越現有先備知識，純粹提取測驗可能只會測出空白，反而增加認知負荷。',
          startSeconds: 82,
          quote: '真正有效的是「主動提取練習（Retrieval Practice）」，也就是闔上書本強迫大腦把答案想出來。',
        },
        {
          statement: '專家與初學者的差異主要來自長期記憶基模帶來的組塊資訊密度。',
          implicitAssumption:
            '假設了知識結構本身是穩定且可明確組塊化的（例如數學、棋藝或結構化理論），但對於高度模糊或缺乏固定規則的開放式問題，基模遷移效果可能受限。',
          startSeconds: 58,
          quote: '單一組塊的「資訊密度」可以透過長期記憶的基模（Schema）大幅提升，這就是專家與初學者解題速度差距的核心。',
        },
      ],
      counterpoints: [
        {
          mainClaim: '工作記憶穩定容量約為 4 個組塊（Cowan 模型）。',
          counterpoint:
            '部分認知資源理論學派認為工作記憶並非固定的「槽位（Slots）」數量，而是連續分配的「注意力資源池」，精確度會隨項目複雜度動態下降而非硬性截斷於 4 個。',
          schoolOrAngle: '資源分配模型 vs. 離散槽位模型',
          startSeconds: 22,
          quote: '真正穩定的容量其實只有大約 4 個「組塊（Chunk）」。',
          uncertaintyNote: '學界對「固定槽位」與「連續資源」兩種模型至今仍有實驗爭論，尚無單一定論。',
        },
      ],
      evidenceChecks: [
        {
          claim: '提取練習比單純反覆重讀更能促進長期保留。',
          status: '有實證支持',
          note: '認知心理學「測試效應（Testing Effect）」有大量實驗室與課堂對照研究支持。',
          startSeconds: 82,
          quote: '不要把「反覆重讀筆記」當成有效學習……真正有效的是「主動提取練習」。',
        },
        {
          claim: '提取失敗後立刻獲得回饋必然帶來正向學習效果。',
          status: '具爭議需查證',
          note: '若任務難度過高導致連續嚴重挫敗，學習動機下降可能抵銷「有意義的困難」帶來的記憶優勢，實際效應量受學習者焦慮度與難度校準影響。',
          startSeconds: 132,
          quote: '即使提取失敗，只要隨後立刻獲得正確回饋，這種「有意義的困難」反而會在大腦留下更強的檢索路徑。',
        },
      ],
      blindSpots: [
        {
          concept: '有意義的困難（Desirable Difficulty）',
          limitation: '課堂未詳細討論「過度困難（Undesirable Difficulty）」與合適難度的界線。',
          inapplicableContext:
            '在學習全新的外語發音、高壓急救操作訓練，或面對學習焦慮極高的初學者時，過早要求無提示提取可能造成錯誤固化或放棄學習。',
          startSeconds: 132,
        },
      ],
      crossDomainLinks: [
        {
          concept: '組塊化與基模壓縮',
          targetDomain: '軟體工程與系統架構設計',
          realWorldCase:
            '資深工程師閱讀程式碼時並非逐行記憶語法，而是直接辨識「設計模式（Design Pattern）」或「MVC 分層」這類大型組塊，因此能快速理解上萬行專案。',
          startSeconds: 58,
        },
        {
          concept: '流暢性錯覺',
          targetDomain: '企業會議簡報與決策管理',
          realWorldCase:
            '聽完一份結構漂亮的簡報往往讓人產生「大家都懂了」的錯覺，實務上常需透過會後無簡報的「口頭復述關鍵決策」來檢驗團隊是否真的達成共識。',
          startSeconds: 82,
        },
      ],
      socraticQuestions: [
        {
          id: 'demo-sq1',
          level: '基礎思辨',
          question: '回想你最近一次考前複習的經驗：有哪些步驟其實只是讓你覺得「很熟」，但並不保證考試時想得出來？',
          hint: '試著從流暢性錯覺與被動輸入（重讀、看影片不暫停）的角度切入。',
          startSeconds: 82,
        },
        {
          id: 'demo-sq2',
          level: '進階推論',
          question: '如果老師強調工作記憶上限約 4 個組塊，那麼一份給初學者看的教學投影片或筆記，在版面與資訊量設計上應該遵守什麼原則？',
          hint: '思考如何避免單一投影片塞入超過 4 個互不相關的全新概念。',
          startSeconds: 22,
        },
        {
          id: 'demo-sq3',
          level: '進階推論',
          question: '「組塊」需要先備知識才能形成，那麼在面對一個完全陌生的新領域時，應該先建立初步基模還是立刻進行提取測驗？兩者該如何切換？',
          hint: '試著設計一個從「鷹架輔助」過渡到「獨立提取」的階段模型。',
          startSeconds: 58,
        },
        {
          id: 'demo-sq4',
          level: '深層批判',
          question: '「有意義的困難」這套理論如果被老師過度濫用，可能造成什麼教學盲點或對學生的不公平？',
          hint: '考量不同先備知識起點、學習焦慮以及缺乏即時高品質回饋的現實課堂限制。',
          startSeconds: 132,
        },
        {
          id: 'demo-sq5',
          level: '深層批判',
          question: '現代學生隨時能用搜尋引擎或 AI 查資料，在「外部記憶垂手可得」的時代，刻意鍛鍊大腦內部的組塊與提取練習是否仍然必要？界線在哪裡？',
          hint: '思考若大腦沒有基本組塊，是否能判斷外部工具給出的答案是對是錯。',
          startSeconds: 4,
        },
      ],
      generatedAt: now,
    },
  };
}
