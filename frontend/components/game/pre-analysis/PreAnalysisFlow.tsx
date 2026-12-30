import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { EntryDialogue } from './EntryDialogue';
import { QuestionView } from './QuestionView';
import { questions } from './questions';
import { Button } from '@/components/ui/button';
import { GameDialogue } from '../shared/GameDialogue';
import { useUserStore } from '@/store/core/userStore';
import { useExperienceStore } from '@/store/core/experienceStore';
import { usePollingStore } from '@/store/core/pollingStore';

interface PreAnalysisFlowProps {
  onComplete: () => void;
  isBackendReady: boolean;
  onReset?: () => void;
}

type FlowStep = 'dialogue' | 'questions' | 'waiting' | 'early-exit-confirmation' | 'ready-to-start';

export const PreAnalysisFlow: React.FC<PreAnalysisFlowProps> = ({
  onComplete,
  isBackendReady,
  onReset,
}) => {
  const [step, setStep] = useState<FlowStep>('dialogue');
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [score, setScore] = useState(0);
  const backgroundStatus = useUserStore((s) => s.backgroundStatus);
  const backgroundError = useUserStore((s) => s.backgroundError);
  const username = useUserStore((s) => s.username);

  const handleStartOver = () => {
    useExperienceStore.getState().resetExperience();
    useUserStore.getState().resetUser();
    onReset?.();
  };

  const handleRetryPolling = () => {
    if (!username) {
      handleStartOver();
      return;
    }
    useUserStore.getState().setProcessing(username);
    usePollingStore.getState().start(username, { immediate: true });
  };
  // Randomize questions with specific rules
  const [shuffledQuestions] = useState(() => {
    // 1. Simple shuffle first
    const shuffled = [...questions].sort(() => Math.random() - 0.5);

    // 2. Rule: Math question (absurd) should never be first
    if (shuffled[0].type === 'absurd') {
      const swapIndex = Math.floor(Math.random() * (shuffled.length - 1)) + 1;
      [shuffled[0], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[0]];
    }

    // 3. Rule: "Is everything going well?" (neutral) should be in the second half
    const neutralIndex = shuffled.findIndex((q) => q.type === 'neutral');
    const midPoint = Math.floor(shuffled.length / 2);

    if (neutralIndex !== -1 && neutralIndex < midPoint) {
      // Move to a random position in the second half
      const newIndex = midPoint + Math.floor(Math.random() * (shuffled.length - midPoint));
      // Swap neutral question with whatever is at newIndex
      [shuffled[neutralIndex], shuffled[newIndex]] = [shuffled[newIndex], shuffled[neutralIndex]];

      // Re-check first rule in case the swap moved an absurd question to the start
      if (shuffled[0].type === 'absurd') {
        // Swap with the second element (or any safe index)
        [shuffled[0], shuffled[1]] = [shuffled[1], shuffled[0]];
      }
    }

    return shuffled;
  });

  const handleStartQuestions = () => {
    setStep('questions');
  };

  const handleAnswer = (scoreDelta: number) => {
    // Check if this was the early exit option (scoreDelta is 0, but we need a way to know for sure)
    // We'll rely on a convention or just pass the option ID from QuestionView if we refactor.
    // simpler: QuestionView triggers onAnswer. If we pass a special "early-exit" flag...
    // Actually, let's just use a unique scoreDelta? No, 0 is used for neutral.
    // Let's modify QuestionView to pass the option ID?
    // OR: We intercept it here based on the option ID if we had it.
    // Since we don't change QuestionView interface yet, let's do a hack:
    // We will inject the option with a specific unique score like -9999 (not used anywhere)
    // But wait, user said "Can I stop doing this?" -> "Do you really want to stop?"

    if (scoreDelta === -9999) {
      setStep('early-exit-confirmation');
      return;
    }

    setScore((prev) => prev + scoreDelta);

    // Auto-advance after a short delay for the score animation to fly
    setTimeout(() => {
      if (currentQuestionIndex < shuffledQuestions.length - 1) {
        setCurrentQuestionIndex((prev) => prev + 1);
      } else {
        if (isBackendReady) {
          setStep('ready-to-start');
        } else {
          setStep('waiting');
        }
      }
    }, 900); // 0.9s delay to see score flying and landing
  };

  // Prepare current question with potentially added "Exit" option
  const currentQuestion = React.useMemo(() => {
    // ...
    // No changes needed here, just context for next part
    const q = shuffledQuestions[currentQuestionIndex];
    // Show early exit only if:
    // 1. Backend is ready
    // 2. User answered at least half of the questions
    const hasAnsweredHalf = currentQuestionIndex >= Math.floor(shuffledQuestions.length / 2);

    if (step === 'questions' && isBackendReady && hasAnsweredHalf) {
      // Return a new object with the extra option
      return {
        ...q,
        options: [
          ...q.options,
          {
            id: 'early-exit',
            text: 'Can I stop doing this?',
            scoreEffect: -9999, // Special signal
          },
        ],
      };
    }
    return q;
  }, [shuffledQuestions, currentQuestionIndex, step, isBackendReady]);

  // Effect to handle completion when waiting
  useEffect(() => {
    if (step === 'waiting' && isBackendReady) {
      // Transition to final ready screen instead of auto-completing
      const timer = setTimeout(() => {
        setStep('ready-to-start');
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [step, isBackendReady]);

  // Surface background polling error cleanly with an explicit retry/reset path
  if (backgroundStatus === 'error') {
    return (
      <div className="flex flex-col items-center justify-center max-w-md mx-auto text-center space-y-6 p-6">
        <p className="text-xl md:text-2xl font-serif text-primary leading-relaxed">
          {backgroundError || 'Something went wrong while analyzing your profile.'}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 w-full justify-center">
          {username && (
            <Button onClick={handleRetryPolling} className="px-6 py-5 text-base font-sans">
              Retry Connection
            </Button>
          )}
          <Button
            variant="outline"
            onClick={handleStartOver}
            className="px-6 py-5 text-base font-sans"
          >
            Start Over
          </Button>
        </div>
      </div>
    );
  }

  // Waiting UI when user finished pre-analysis questions before backend became ready
  if (step === 'waiting') {
    return (
      <div className="flex flex-col items-center justify-center text-center space-y-4 p-6">
        <Loader2 className="w-10 h-10 animate-spin text-primary" />
        <p className="text-xl md:text-2xl font-serif text-primary">
          Finishing up your film analysis...
        </p>
      </div>
    );
  }

  // Early Exit Confirmation UI
  if (step === 'early-exit-confirmation') {
    return (
      <div className="flex flex-col items-center justify-center h-full w-full">
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="flex flex-col items-center max-w-md text-center space-y-8 p-6"
        >
          <h2 className="text-2xl md:text-3xl font-serif text-primary leading-relaxed">
            Do you really want to stop doing this?
          </h2>
          <div className="flex flex-col w-full gap-4">
            <Button
              variant="outline"
              onClick={() => setStep('ready-to-start')}
              className="w-full py-6 text-lg border-primary/20 bg-background/50 hover:bg-primary/10 hover:text-primary hover:border-primary/50 transition-all duration-300"
            >
              Yes
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                if (currentQuestionIndex < shuffledQuestions.length - 1) {
                  setCurrentQuestionIndex((prev) => prev + 1);
                  setStep('questions');
                } else {
                  if (isBackendReady) {
                    setStep('ready-to-start');
                  } else {
                    setStep('waiting');
                  }
                }
              }}
              className="w-full py-6 text-lg border-primary/20 bg-background/50 hover:bg-primary/10 hover:text-primary hover:border-primary/50 transition-all duration-300"
            >
              No
            </Button>
          </div>
        </motion.div>
      </div>
    );
  }

  // Unified Final "Ready to Start" UI
  if (step === 'ready-to-start') {
    return (
      <GameDialogue
        messages={[
          <p key="msg1">I appreciate your answers</p>,
          <p key="msg2">
            You scored{' '}
            <span
              className="font-bold text-3xl ml-1"
              style={score ? { color: score > 0 ? '#22c55e' : '#ef4444' } : {}}
            >
              {score > 0 ? '+' : ''}
              {score}
            </span>
            <span className="font-bold text-3xl mr-1">/100</span>.
          </p>,
          <p key="msg3">While you were dealing with the questions I went through your films</p>,
          <p key="msg4" className="font-bold text-2xl md:text-4xl pt-2">
            We&apos;re ready to start
          </p>,
        ]}
        buttonText="Let's start"
        onComplete={() => onComplete()}
      />
    );
  }

  return (
    <div className="w-full max-w-4xl mx-auto">
      <AnimatePresence mode="wait">
        {step === 'dialogue' && (
          <motion.div
            key="dialogue"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <EntryDialogue onStart={handleStartQuestions} />
          </motion.div>
        )}

        {step === 'questions' && (
          <motion.div
            key="questions"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <QuestionView
              key={currentQuestion.id}
              question={currentQuestion}
              currentScore={score}
              onAnswer={handleAnswer}
              onScoreUpdate={(delta) => setScore((prev) => prev + delta)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
