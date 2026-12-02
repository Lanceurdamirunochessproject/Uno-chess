
"use strict";

const { Chess } = require("chess.js");

// =====================================
// UNO.CHESS ENGINE
// =====================================

const UNO_ENGINE = {
  name: "UNO.CHESS ENGINE",
  version: "1.0.0",
  maxDepth: 5,
  pieceValues: {
    p: 100,
    n: 320,
    b: 330,
    r: 500,
    q: 900,
    k: 20000
  }
};

// =====================================
// ÉVALUATION DU MATÉRIEL
// =====================================

function evaluateMaterial(game) {
  let score = 0;

  for (const row of game.board()) {
    for (const piece of row) {
      if (!piece) continue;

      const value = UNO_ENGINE.pieceValues[piece.type];

      score += piece.color === "w" ? value : -value;
    }
  }

  return score;
}

// =====================================
// CONTRÔLE DU CENTRE
// =====================================

function evaluateCenter(game) {
  const centerSquares = ["d4", "e4", "d5", "e5"];
  let score = 0;

  for (const square of centerSquares) {
    score += (
      game.attackers(square, "w").length -
      game.attackers(square, "b").length
    ) * 8;
  }

  return score;
}

// =====================================
// MOBILITÉ
// =====================================

function evaluateMobility(game) {
  const currentTurn = game.turn();
  const currentMoves = game.moves().length;
  const copy = new Chess(game.fen());

  const fenParts = game.fen().split(" ");
  fenParts[1] = currentTurn === "w" ? "b" : "w";

  try {
    copy.load(fenParts.join(" "));
  } catch {
    return 0;
  }

  const opponentMoves = copy.moves().length;

  const difference = currentTurn === "w"
    ? currentMoves - opponentMoves
    : opponentMoves - currentMoves;

  return difference * 2;
}

// =====================================
// ÉVALUATION COMPLÈTE
// =====================================

function evaluatePosition(game) {
  if (game.isCheckmate()) {
    return game.turn() === "w" ? -100000 : 100000;
  }

  if (game.isDraw() || game.isStalemate() ||
      game.isThreefoldRepetition() ||
      game.isInsufficientMaterial()) {
    return 0;
  }

  return (
    evaluateMaterial(game) +
    evaluateCenter(game) +
    evaluateMobility(game)
  );
}

// =====================================
// MINIMAX + ALPHA-BÊTA
// =====================================

function minimax(game, depth, alpha, beta, maximizingPlayer) {
  if (depth === 0 || game.isGameOver()) {
    return evaluatePosition(game);
  }

  const moves = game.moves({ verbose: true });

  if (maximizingPlayer) {
    let bestScore = -Infinity;

    for (const move of moves) {
      game.move(move);

      const score = minimax(
        game, depth - 1, alpha, beta, false
      );

      game.undo();

      bestScore = Math.max(bestScore, score);
      alpha = Math.max(alpha, bestScore);

      if (beta <= alpha) break;
    }

    return bestScore;
  }

  let bestScore = Infinity;

  for (const move of moves) {
    game.move(move);

    const score = minimax(
      game, depth - 1, alpha, beta, true
    );

    game.undo();

    bestScore = Math.min(bestScore, score);
    beta = Math.min(beta, bestScore);

    if (beta <= alpha) break;
  }

  return bestScore;
}

// =====================================
// MEILLEUR COUP
// =====================================

function findBestMove(game, depth = 3) {
  const moves = game.moves({ verbose: true });

  if (moves.length === 0) return null;

  const maximizingPlayer = game.turn() === "w";
  let bestMove = null;

  let bestScore = maximizingPlayer ? -Infinity : Infinity;

  for (const move of moves) {
    game.move(move);

    const score = minimax(
      game,
      depth - 1,
      -Infinity,
      Infinity,
      !maximizingPlayer
    );

    game.undo();

    if (
      (maximizingPlayer && score > bestScore) ||
      (!maximizingPlayer && score < bestScore)
    ) {
      bestScore = score;
      bestMove = move;
    }
  }

  return { move: bestMove, score: bestScore, depth };
}

// =====================================
// MAT EN UN COUP
// =====================================

function findMateInOne(match, side) {
  if (!match?.chess || !match.hands) return null;

  const game = new Chess(match.chess.fen());

  if (game.turn() !== side) return null;

  const hand = match.hands[side] || [];
  const moves = game.moves({ verbose: true });
  const solutions = [];

  for (let cardIndex = 0; cardIndex < hand.length; cardIndex++) {
    const card = hand[cardIndex];

    const fatalityWild =
      match.mode === "fatality" &&
      ["+4", "+6", "+10"].includes(card.value);

    const cardMatches =
      fatalityWild ||
      card.color === "joker" ||
      card.color === match.activeColor ||
      card.value === match.discard?.value;

    if (!cardMatches) continue;

    for (const move of moves) {
      const allowedPiece =
        fatalityWild ||
        card.color === "joker" ||
        (card.color === "rouge" &&
          (move.piece === "r" || move.piece === "q")) ||
        (card.color === "bleu" && move.piece === "n") ||
        (card.color === "vert" && move.piece === "b") ||
        (card.color === "jaune" && move.piece === "p");

      if (!allowedPiece) continue;

      const played = game.move({
        from: move.from,
        to: move.to,
        promotion: move.promotion
      });

      if (played) {
        if (game.isCheckmate()) {
          solutions.push({
            card,
            cardIndex,
            move: {
              from: played.from,
              to: played.to,
              san: played.san
            },
            solution: played.san
          });
        }

        game.undo();
      }
    }
  }

  if (solutions.length === 0) return null;

  return {
    type: "mate-in-one",
    fen: game.fen(),
    side,
    solutions
  };
}

// =====================================
// TEST DU GÉNÉRATEUR DE MAT
// =====================================

function testMateGenerator() {
  const game = new Chess(
    "7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
  );

  const match = {
    mode: "classique",
    chess: game,
    hands: {
      w: [{ value: "5", color: "rouge" }],
      b: []
    },
    activeColor: "rouge",
    discard: { value: "5", color: "rouge" }
  };

  return findMateInOne(match, "w");
}

function testAcademyProblem(mode, number) {
  const problem = academyProblemBank[mode]?.[number];

  if (!problem) {
    return {
      success: false,
      error: "Problème introuvable."
    };
  }

  const game = new Chess(problem.fen);

  const match = {
    mode,
    chess: game,
    hands: {
      [problem.side]: problem.hand,
      [problem.side === "w" ? "b" : "w"]: []
    },
    activeColor: problem.activeColor,
    discard: problem.discard
  };

  const result = findMateInOne(match, problem.side);

  return {
    success: !!result,
    solutions: result?.solutions || []
  };
}

// =====================================
// BANQUE DES 20 PROBLÈMES
// =====================================

const academyProblemBank = {
  classique: {
    1: {
      fen: "7k/8/5KQ1/8/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "5", color: "rouge" }],
      difficulty: 1
    },
    2: {
      fen: "k7/8/1QK5/8/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "5", color: "rouge" }],
      difficulty: 2
    },
    3: {
      fen: "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "5", color: "rouge" }],
      difficulty: 3
    },
    4: {
      fen: "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "5", color: "rouge" }],
      difficulty: 4
    },
    5: {
      fen: "k7/1RB5/1K6/8/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "5", color: "rouge" }],
      difficulty: 5
    },
    6: {
      fen: "k7/8/2K5/1NB5/8/8/8/1R6 w - - 0 1",
      side: "w",
      activeColor: "bleu",
      discard: { value: "5", color: "bleu" },
      hand: [{ value: "5", color: "bleu" }],
      difficulty: 6
    },
    7: {
      fen: "k1B5/3N4/2K5/2B5/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "vert",
      discard: { value: "5", color: "vert" },
      hand: [{ value: "5", color: "vert" }],
      difficulty: 7
    },
    8: {
      fen: "7k/8/3N1KQ1/8/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "bleu",
      discard: { value: "5", color: "bleu" },
      hand: [{ value: "5", color: "bleu" }],
      difficulty: 8
    },
    9: {
      fen: "7k/8/4BKP1/5B2/8/8/8/8 w - - 0 1",
      side: "w",
      activeColor: "jaune",
      discard: { value: "5", color: "jaune" },
      hand: [{ value: "5", color: "jaune" }],
      difficulty: 9
    },
    10: {
      fen: "7k/8/5K2/8/8/8/8/6Q1 w - - 0 1",
      side: "w",
      activeColor: "rouge",
      discard: { value: "JOKER", color: "joker" },
      hand: [{ value: "JOKER", color: "joker" }],
      difficulty: 10
    }
  },

  fatality: {
    1: {
      fen: "8/8/8/8/8/1qk5/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+4", color: "rouge" }],
      difficulty: 1
    },
    2: {
      fen: "8/8/8/8/8/5kq1/8/7K b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+6", color: "bleu" }],
      difficulty: 2
    },
    3: {
      fen: "1q6/8/8/8/8/2k5/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+10", color: "vert" }],
      difficulty: 3
    },
    4: {
      fen: "2q5/8/8/8/8/1k6/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+4", color: "jaune" }],
      difficulty: 4
    },
    5: {
      fen: "8/8/8/8/8/6k1/5br1/7K b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+6", color: "rouge" }],
      difficulty: 5
    },
    6: {
      fen: "6r1/8/8/8/5bn1/5k2/8/7K b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+10", color: "bleu" }],
      difficulty: 6
    },
    7: {
      fen: "8/8/8/8/5b2/5k2/4n3/5b1K b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+4", color: "vert" }],
      difficulty: 7
    },
    8: {
      fen: "8/8/8/8/8/1qk1n3/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+6", color: "jaune" }],
      difficulty: 8
    },
    9: {
      fen: "8/8/8/8/2b5/1pkb4/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "+10", color: "rouge" }],
      difficulty: 9
    },
    10: {
      fen: "1q6/8/8/8/8/2k5/8/K7 b - - 0 1",
      side: "b",
      activeColor: "rouge",
      discard: { value: "5", color: "rouge" },
      hand: [{ value: "JOKER", color: "joker" }],
      difficulty: 10
    }
  }
};

// =====================================
// RÉCUPÉRER UN PROBLÈME
// =====================================

function getAcademyProblem(mode, number) {
  return academyProblemBank[mode]?.[number] || null;
}

// =====================================
// GÉNÉRATEUR DE MAT EN UN COUP
// =====================================

function generateMateInOnePuzzle(
  maxAttempts = 300,
  mode = "classique",
  maxDurationMs = 3000
) {
  const startTime = Date.now();

  const problems = Object.entries(
    academyProblemBank[mode] || {}
  ).filter(([number, problem]) => {
    return !/[pP]/.test(problem.fen.split(" ")[0]);
  });

  if (problems.length === 0) {
    console.error("Aucun modèle disponible pour :", mode);
    return null;
  }

  problems.sort(() => Math.random() - 0.5);

  let attempts = 0;

  for (const [number, problem] of problems) {
    if (attempts >= maxAttempts) break;
    if (Date.now() - startTime >= maxDurationMs) break;

    const transformations = [
      { files: false, ranks: false },
      { files: true, ranks: false },
      { files: false, ranks: true },
      { files: true, ranks: true }
    ];

    transformations.sort(() => Math.random() - 0.5);

    for (const transform of transformations) {
      if (attempts >= maxAttempts) break;
      if (Date.now() - startTime >= maxDurationMs) break;

      attempts++;

      const parts = problem.fen.split(" ");
      const ranks = parts[0].split("/");

      const board = ranks.map(rank => {
        const squares = [];

        for (const char of rank) {
          if (/\d/.test(char)) {
            for (let i = 0; i < Number(char); i++) {
              squares.push("");
            }
          } else {
            squares.push(char);
          }
        }

        return squares;
      });

      if (transform.files) {
        board.forEach(rank => rank.reverse());
      }

      if (transform.ranks) {
        board.reverse();
      }

      const encodedBoard = board.map(rank => {
        let result = "";
        let empty = 0;

        for (const square of rank) {
          if (!square) {
            empty++;
          } else {
            if (empty > 0) {
              result += empty;
              empty = 0;
            }

            result += square;
          }
        }

        if (empty > 0) result += empty;

        return result;
      }).join("/");

      parts[0] = encodedBoard;
      parts[2] = "-";
      parts[3] = "-";

      const transformedFen = parts.join(" ");
      let game;

      try {
        game = new Chess(transformedFen);
      } catch {
        continue;
      }

      const side = game.turn();

      if (side !== problem.side) continue;

      if (
        !Array.isArray(problem.hand) ||
        problem.hand.length === 0 ||
        !problem.discard
      ) {
        continue;
      }

      const match = {
        mode,
        chess: game,
        hands: {
          [side]: problem.hand.map(card => ({ ...card })),
          [side === "w" ? "b" : "w"]: []
        },
        activeColor: problem.activeColor || problem.discard.color,
        discard: { ...problem.discard }
      };

      const puzzle = findMateInOne(match, side);

      if (!puzzle) continue;

      return {
        ...puzzle,
        mode,
        hand: problem.hand.map(card => ({ ...card })),
        activeColor: problem.activeColor,
        discard: { ...problem.discard },
        id: "UNO-MATE-" + Date.now() + "-" + attempts,
        attempts,
        sourceLevel: Number(number),
        fallback: false,
        infinite: true
      };
    }
  }

  return null;
}

// =====================================
// GÉNÉRATEUR : GAGNER UNE PIÈCE
// =====================================

function generateWinPiecePuzzle(maxAttempts = 2500, mode = "classique") {
  const colors = ["rouge", "bleu", "vert", "jaune"];

  const values = {
    p: 100,
    n: 320,
    b: 330,
    r: 500,
    q: 900
  };

  const deck = [];

  const specialCards = mode === "fatality"
    ? ["+2", "+4", "+6", "+10", "↔", "PASSE"]
    : ["+2", "↔", "PASSE"];

  for (const color of colors) {
    for (let n = 0; n <= 9; n++) {
      deck.push({ value: String(n), color });
    }

    for (const value of specialCards) {
      deck.push({ value, color });
    }
  }

  for (let i = 0; i < 4; i++) {
    deck.push({ value: "JOKER", color: "joker" });
    deck.push({ value: "+4", color: "joker" });

    if (mode === "fatality") {
      deck.push({ value: "+10", color: "joker" });
    }
  }

  const maxCards = mode === "fatality" ? 15 : 7;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const game = new Chess();
    const randomPlies = 12 + Math.floor(Math.random() * 30);

    for (let i = 0; i < randomPlies; i++) {
      const moves = game.moves({ verbose: true });

      if (moves.length === 0) break;

      const move = moves[Math.floor(Math.random() * moves.length)];

      game.move({
        from: move.from,
        to: move.to,
        promotion: "q"
      });
    }

    if (game.isGameOver() || game.isCheck()) continue;

    const side = game.turn();
    const shuffledDeck = [...deck];

    for (let i = shuffledDeck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffledDeck[i], shuffledDeck[j]] =
        [shuffledDeck[j], shuffledDeck[i]];
    }

    const hand = shuffledDeck.splice(
      0,
      1 + Math.floor(Math.random() * maxCards)
    );

    for (const activeColor of colors) {
      const discard = {
        value: "5",
        color: activeColor
      };

      const solutions = [];
      const moves = game.moves({ verbose: true });

      for (let cardIndex = 0; cardIndex < hand.length; cardIndex++) {
        const card = hand[cardIndex];

        const fatalityWild =
          mode === "fatality" &&
          ["+4", "+6", "+10"].includes(card.value);

        const cardMatches =
          fatalityWild ||
          card.color === "joker" ||
          card.color === activeColor ||
          card.value === discard.value;

        if (!cardMatches) continue;

        for (const move of moves) {
          if (!move.captured) continue;
          if ((values[move.captured] || 0) < 300) continue;

          const allowedPiece =
            fatalityWild ||
            card.color === "joker" ||
            (card.color === "rouge" &&
              (move.piece === "r" || move.piece === "q")) ||
            (card.color === "bleu" && move.piece === "n") ||
            (card.color === "vert" && move.piece === "b") ||
            (card.color === "jaune" && move.piece === "p");

          if (!allowedPiece) continue;

          const played = game.move({
            from: move.from,
            to: move.to,
            promotion: move.promotion
          });

          if (!played) continue;

          if (game.isGameOver()) {
            game.undo();
            continue;
          }

          // Éviter les captures immédiatement récupérables.
          const canRecapture = game.moves({ verbose: true }).some(reply =>
            reply.to === played.to &&
            reply.captured === played.piece
          );

          if (canRecapture) {
            game.undo();
            continue;
          }

          solutions.push({
            card,
            cardIndex,
            move: {
              from: played.from,
              to: played.to,
              san: played.san
            },
            solution: played.san,
            captured: played.captured
          });

          game.undo();
        }
      }

      if (solutions.length > 0) {
        return {
          type: "gagner-une-piece",
          goal: "capture-piece",
          fen: game.fen(),
          side,
          solutions,
          mode,
          hand,
          activeColor,
          discard,
          id: "UNO-PIECE-" + Date.now() + "-" + attempt,
          attempts: attempt + 1,
          infinite: true
        };
      }
    }
  }

  return null;
}

// =====================================
// GÉNÉRATION DES ACTIONS UNO.CHESS
// =====================================

function generateUnoActions(game, hand, match) {
  const actions = [];

  if (!game || !Array.isArray(hand) || !match || !match.discard) {
    return [];
  }

  const legalMoves = game.moves({ verbose: true });

  for (let cardIndex = 0; cardIndex < hand.length; cardIndex++) {
    const card = hand[cardIndex];

    const fatalityWild =
      match.mode === "fatality" &&
      ["+4", "+6", "+10"].includes(card.value);

    const matches =
      fatalityWild ||
      card.color === "joker" ||
      card.color === match.activeColor ||
      card.value === match.discard.value;

    if (!matches) continue;

    for (const move of legalMoves) {
      const piece = move.piece;

      const allowed =
        fatalityWild ||
        card.color === "joker" ||
        (card.color === "rouge" &&
          (piece === "r" || piece === "q")) ||
        (card.color === "bleu" && piece === "n") ||
        (card.color === "vert" && piece === "b") ||
        (card.color === "jaune" && piece === "p");

      if (!allowed) continue;

      actions.push({
        type: "play",
        cardIndex,
        card,
        from: move.from,
        to: move.to,
        promotion: move.promotion || null,
        san: move.san
      });
    }
  }

  if (actions.length === 0) {
    actions.push({ type: "draw" });
  }

  return actions;
}

// =====================================
// VALIDATION DES ACTIONS
// =====================================

function isValidUnoAction(game, hand, match, action) {
  if (
    !game ||
    !Array.isArray(hand) ||
    !match ||
    !match.discard ||
    !action ||
    action.type !== "play" ||
    !Number.isInteger(action.cardIndex)
  ) {
    return false;
  }

  const card = hand[action.cardIndex];

  if (!card) return false;

  const fatalityWild =
    match.mode === "fatality" &&
    ["+4", "+6", "+10"].includes(card.value);

  const cardMatches =
    fatalityWild ||
    card.color === "joker" ||
    card.color === match.activeColor ||
    card.value === match.discard.value;

  if (!cardMatches) return false;

  const legalMoves = game.moves({ verbose: true });

  const move = legalMoves.find(m =>
    m.from === action.from &&
    m.to === action.to &&
    (m.promotion || null) === (action.promotion || null)
  );

  if (!move) return false;

  const allowedPiece =
    fatalityWild ||
    card.color === "joker" ||
    (card.color === "rouge" &&
      (move.piece === "r" || move.piece === "q")) ||
    (card.color === "bleu" && move.piece === "n") ||
    (card.color === "vert" && move.piece === "b") ||
    (card.color === "jaune" && move.piece === "p");

  return allowedPiece;
}

// =====================================
// SIMULATION DES ACTIONS UNO.CHESS
// =====================================

function simulateUnoAction(game, hand, match, action) {
  if (!isValidUnoAction(game, hand, match, action)) {
    return null;
  }

  const card = hand[action.cardIndex];
  const nextGame = new Chess(game.fen());
  const nextHand = hand.map(c => ({ ...c }));

  const nextMatch = {
    ...match,
    discard: { ...match.discard },
    hands: match.hands
      ? {
          w: (match.hands.w || []).map(c => ({ ...c })),
          b: (match.hands.b || []).map(c => ({ ...c }))
        }
      : undefined
  };

  const move = nextGame.move({
    from: action.from,
    to: action.to,
    promotion: action.promotion || "q"
  });

  if (!move) return null;

  nextHand.splice(action.cardIndex, 1);

  if (nextMatch.hands) {
    const side = game.turn();
    nextMatch.hands[side] = nextHand.map(c => ({ ...c }));
  }

  nextMatch.discard = { ...card };
  nextMatch.turn = nextGame.turn();

  const penalties = {
    "+2": 2,
    "+4": 4,
    "+6": 6,
    "+10": 10
  };

  const penalty = penalties[card.value] || 0;

  if (card.value === "PASSE" && nextMatch.opponentHand) {
    nextMatch.opponentHand = nextMatch.opponentHand.slice(1);
  }

  if (penalty > 0) {
    nextMatch.pendingPenalty = penalty;
  }

  if (card.color === "joker" || card.value === "↔") {
    nextMatch.activeColor = null;
  } else {
    nextMatch.activeColor = card.color;
  }

  return {
    game: nextGame,
    hand: nextHand,
    match: nextMatch,
    move,
    card
  };
}

// =====================================
// MEILLEURE ACTION UNO.CHESS
// =====================================

function findBestUnoAction(game, match, side = null) {
  if (!game || !match || !match.hands) {
    return null;
  }

  const currentSide = side || game.turn();

  if (game.turn() !== currentSide) {
    return null;
  }

  const hand = match.hands[currentSide] || [];

  const actions = generateUnoActions(game, hand, match);

  if (actions.length === 0) return null;

  if (actions[0].type === "draw") {
    return {
      action: actions[0],
      score: evaluatePosition(game),
      depth: 0
    };
  }

  const maximizingPlayer = currentSide === "w";
  let bestAction = null;

  let bestScore = maximizingPlayer ? -Infinity : Infinity;

  for (const action of actions) {
    const result = simulateUnoAction(game, hand, match, action);

    if (!result) continue;

    const score = evaluatePosition(result.game);

    if (
      (maximizingPlayer && score > bestScore) ||
      (!maximizingPlayer && score < bestScore)
    ) {
      bestScore = score;
      bestAction = action;
    }
  }

  if (!bestAction) return null;

  return {
    action: bestAction,
    score: bestScore,
    depth: 1
  };
}

// =====================================
// EXPORTS
// =====================================

module.exports = {
  UNO_ENGINE,
  evaluateMaterial,
  evaluateCenter,
  evaluateMobility,
  evaluatePosition,
  minimax,
  findBestMove,
  findBestUnoAction,
  findMateInOne,
  testMateGenerator,
  testAcademyProblem,
  getAcademyProblem,
  generateMateInOnePuzzle,
  generateWinPiecePuzzle,
  generateUnoActions,
  isValidUnoAction,
  simulateUnoAction
};
