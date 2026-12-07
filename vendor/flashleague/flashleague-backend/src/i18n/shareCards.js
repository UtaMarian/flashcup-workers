// Text of the social share cards (services/shareCardService.js), in the
// game's 9 languages. The card's language comes from the sharer (`?lang=`),
// because link-preview crawlers have no language of their own.
//
// Trophy names, cup rounds and the like come from the game's own translations
// (shareGameStrings.json, extracted from the frontend's i18n), so a card says
// exactly what the game says.
const GAME = require("./shareGameStrings.json");

const LANGS = ["ro", "en", "es", "fr", "pt", "ru", "tr", "ja", "zh"];
const DEFAULT_LANG = "ro";

const LOCALE = {
  ro: "ro-RO", en: "en-GB", es: "es-ES", fr: "fr-FR", pt: "pt-PT", ru: "ru-RU", tr: "tr-TR", ja: "ja-JP", zh: "zh-CN",
};
const OG_LOCALE = {
  ro: "ro_RO", en: "en_GB", es: "es_ES", fr: "fr_FR", pt: "pt_PT", ru: "ru_RU", tr: "tr_TR", ja: "ja_JP", zh: "zh_CN",
};

const STR = {
  ro: {
    playFree: "JOACĂ GRATUIT", tbd: "De stabilit", leagueRound: "Etapa {n}", cupRound: "Runda {n}", final: "FINAL",
    afterPens: "după penalty-uri {s}", goal: "Gol", ownGoal: "(ag)", moreGoals: "+{n} goluri",
    liveNow: "● LIVE ACUM", liveCta: "Intră pe stadion și susține-ți echipa!", upcomingCta: "Cine câștigă? Fă-ți pronosticul în Flash Cup",
    metaMatchFinal: "Rezultat final · {league}. Vezi faza cu faza pe Flash Cup.", metaMatchLive: "Meci live acum în {league}. Intră pe stadion!", metaMatchUpcoming: "{league} · {when}. Cine câștigă?",
    club: "CLUB", clubFallback: "Club Flash Cup", players: "Jucători", avgLevel: "Nivel mediu", trophies: "Trofee", seasonWdl: "Sezon V-E-Î", form: "FORMĂ",
    W: "V", D: "E", L: "Î", metaTeam: "{sub}. {players} jucători, {trophies} trofee. Alătură-te clubului!",
    player: "JUCĂTOR", playerFallback: "Jucător", lvlShort: "NV. {n}", freeAgent: "Agent liber", apps: "Meciuri", goals: "Goluri", assists: "Pase decisive", avgRating: "Notă medie",
    metaPlayer: "{pos}{team} · nivel {lvl}. Sezon: {apps} meciuri, {g} goluri, {a} pase decisive.", atTeam: " la {team}",
    invitePill: "INVITAȚIE PERSONALĂ", invites: "te invită în Flash Cup", perk1: "Creează-ți fotbalistul și antrenează-l zilnic", perk2: "Joacă meciuri live alături de echipa ta", perk3: "Urcă în ligă și ridică trofee", code: "COD",
    metaInviteTitle: "{name} te invită în Flash Cup", metaInvite: "Joc de fotbal online gratuit: creează-ți fotbalistul, joacă meciuri live cu echipa ta și câștigă trofee. Intră prin invitația mea!",
    trophyEyebrow: "TROFEU · SEZONUL {n}", bestPlayer: "Cel mai bun jucător al ligii", bestPlayerPlace: "Locul {n} · cel mai bun jucător", topScorer: "Golgheterul ligii", wonBy: "CÂȘTIGAT DE", squad: "LOTUL",
    metaTrophyTitle: "{who} a câștigat {comp}", metaTrophy: "Sezonul {n} în Flash Cup. Joacă și tu și luptă pentru trofee!",
    champPromoted: "CAMPIOANĂ ȘI PROMOVATĂ", champion: "CAMPIOANĂ", promoted: "PROMOVATĂ", qualChampions: "CALIFICATĂ ÎN CUPA CAMPIONILOR", qualIntl: "CALIFICATĂ ÎN CUPA INTERNAȚIONALĂ",
    seasonN: "SEZONUL {n}", finalPlace: "Loc final", points: "Puncte", wdl: "V-E-Î", goalsTile: "Goluri", starPlayer: "Vedeta sezonului: {name}",
    titleChampion: "{team} a câștigat {league}", titlePromoted: "{team} a promovat din {league}", titleSeason: "{team} a încheiat sezonul în {league}",
    metaSeason: "Sezonul {n}: locul {pos}, {pts} puncte. Alătură-te clubului în Flash Cup!",
    passEyebrow: "SEASON PASS · SEZONUL {n}", passDone: "a completat Season Pass-ul!", passLevel: "a ajuns la nivelul {n}", levelOf: "NIVEL {n} / {total}", passCta: "Câștigă recompense jucând în fiecare zi.",
    metaPassDoneTitle: "{name} a completat Season Pass-ul", metaPassTitle: "{name} · nivel {n} în Season Pass", metaPass: "Season Pass, sezonul {n}: {pp} puncte. Joacă Flash Cup și deblochează recompense!",
    predEyebrow: "PRONOSTIC CÂȘTIGĂTOR · {league}", draw: "EGAL", winOf: "VICTORIE {team}", guessed: "{name} a ghicit: {pick}", cash: "CASH",
    metaPredTitle: "{name} a ghicit {home} {hg}–{ag} {away}", metaPred: "Pronostic câștigător: +{cash} cash. Fă-ți și tu pronosticurile în Flash Cup!",
    notFound: "Pagina nu există.", openInGame: "Deschide în Flash Cup",
    frame: { BRONZE: "Bronz", SILVER: "Argint", GOLD: "Aur", PLATINUM: "Platină", RUBY: "Rubin", SAPPHIRE: "Safir", DIAMOND: "Diamant", ELITE: "Elită", LEGEND: "Legendă" },
  },
  en: {
    playFree: "PLAY FOR FREE", tbd: "TBD", leagueRound: "Matchday {n}", cupRound: "Round {n}", final: "FULL TIME",
    afterPens: "{s} on penalties", goal: "Goal", ownGoal: "(og)", moreGoals: "+{n} goals",
    liveNow: "● LIVE NOW", liveCta: "Come into the stadium and back your team!", upcomingCta: "Who wins? Make your prediction in Flash Cup",
    metaMatchFinal: "Full time · {league}. Relive every move on Flash Cup.", metaMatchLive: "Live now in {league}. Come into the stadium!", metaMatchUpcoming: "{league} · {when}. Who wins?",
    club: "CLUB", clubFallback: "Flash Cup club", players: "Players", avgLevel: "Avg level", trophies: "Trophies", seasonWdl: "Season W-D-L", form: "FORM",
    W: "W", D: "D", L: "L", metaTeam: "{sub}. {players} players, {trophies} trophies. Join the club!",
    player: "PLAYER", playerFallback: "Player", lvlShort: "LV. {n}", freeAgent: "Free agent", apps: "Apps", goals: "Goals", assists: "Assists", avgRating: "Avg rating",
    metaPlayer: "{pos}{team} · level {lvl}. Season: {apps} apps, {g} goals, {a} assists.", atTeam: " at {team}",
    invitePill: "PERSONAL INVITE", invites: "invites you to Flash Cup", perk1: "Create your footballer and train every day", perk2: "Play live matches with your team", perk3: "Climb the league and lift trophies", code: "CODE",
    metaInviteTitle: "{name} invites you to Flash Cup", metaInvite: "Free online football game: create your footballer, play live matches with your team and win trophies. Join through my invite!",
    trophyEyebrow: "TROPHY · SEASON {n}", bestPlayer: "Best player in the league", bestPlayerPlace: "Place {n} · best player", topScorer: "League top scorer", wonBy: "WON BY", squad: "SQUAD",
    metaTrophyTitle: "{who} won the {comp}", metaTrophy: "Season {n} in Flash Cup. Join in and fight for trophies!",
    champPromoted: "CHAMPIONS AND PROMOTED", champion: "CHAMPIONS", promoted: "PROMOTED", qualChampions: "QUALIFIED FOR THE CHAMPIONS CUP", qualIntl: "QUALIFIED FOR THE INTERNATIONAL CUP",
    seasonN: "SEASON {n}", finalPlace: "Final place", points: "Points", wdl: "W-D-L", goalsTile: "Goals", starPlayer: "Star of the season: {name}",
    titleChampion: "{team} won {league}", titlePromoted: "{team} promoted from {league}", titleSeason: "{team} finished the season in {league}",
    metaSeason: "Season {n}: place {pos}, {pts} points. Join the club in Flash Cup!",
    passEyebrow: "SEASON PASS · SEASON {n}", passDone: "completed the Season Pass!", passLevel: "reached level {n}", levelOf: "LEVEL {n} / {total}", passCta: "Earn rewards by playing every day.",
    metaPassDoneTitle: "{name} completed the Season Pass", metaPassTitle: "{name} · level {n} in the Season Pass", metaPass: "Season Pass, season {n}: {pp} points. Play Flash Cup and unlock rewards!",
    predEyebrow: "WINNING PREDICTION · {league}", draw: "DRAW", winOf: "{team} TO WIN", guessed: "{name} called it: {pick}", cash: "CASH",
    metaPredTitle: "{name} called {home} {hg}–{ag} {away}", metaPred: "Winning prediction: +{cash} cash. Make your own predictions in Flash Cup!",
    notFound: "This page doesn't exist.", openInGame: "Open in Flash Cup",
    frame: { BRONZE: "Bronze", SILVER: "Silver", GOLD: "Gold", PLATINUM: "Platinum", RUBY: "Ruby", SAPPHIRE: "Sapphire", DIAMOND: "Diamond", ELITE: "Elite", LEGEND: "Legend" },
  },
  es: {
    playFree: "JUEGA GRATIS", tbd: "Por decidir", leagueRound: "Jornada {n}", cupRound: "Ronda {n}", final: "FINAL",
    afterPens: "{s} en penaltis", goal: "Gol", ownGoal: "(pp)", moreGoals: "+{n} goles",
    liveNow: "● EN DIRECTO", liveCta: "¡Entra al estadio y apoya a tu equipo!", upcomingCta: "¿Quién gana? Haz tu pronóstico en Flash Cup",
    metaMatchFinal: "Resultado final · {league}. Revive cada jugada en Flash Cup.", metaMatchLive: "En directo en {league}. ¡Entra al estadio!", metaMatchUpcoming: "{league} · {when}. ¿Quién gana?",
    club: "CLUB", clubFallback: "Club de Flash Cup", players: "Jugadores", avgLevel: "Nivel medio", trophies: "Trofeos", seasonWdl: "Temporada G-E-P", form: "FORMA",
    W: "G", D: "E", L: "P", metaTeam: "{sub}. {players} jugadores, {trophies} trofeos. ¡Únete al club!",
    player: "JUGADOR", playerFallback: "Jugador", lvlShort: "NV. {n}", freeAgent: "Agente libre", apps: "Partidos", goals: "Goles", assists: "Asistencias", avgRating: "Nota media",
    metaPlayer: "{pos}{team} · nivel {lvl}. Temporada: {apps} partidos, {g} goles, {a} asistencias.", atTeam: " en {team}",
    invitePill: "INVITACIÓN PERSONAL", invites: "te invita a Flash Cup", perk1: "Crea tu futbolista y entrénalo cada día", perk2: "Juega partidos en directo con tu equipo", perk3: "Sube en la liga y levanta trofeos", code: "CÓDIGO",
    metaInviteTitle: "{name} te invita a Flash Cup", metaInvite: "Juego de fútbol online gratis: crea tu futbolista, juega partidos en directo con tu equipo y gana trofeos. ¡Entra con mi invitación!",
    trophyEyebrow: "TROFEO · TEMPORADA {n}", bestPlayer: "Mejor jugador de la liga", bestPlayerPlace: "Puesto {n} · mejor jugador", topScorer: "Máximo goleador de la liga", wonBy: "GANADO POR", squad: "PLANTILLA",
    metaTrophyTitle: "{who} ganó {comp}", metaTrophy: "Temporada {n} en Flash Cup. ¡Únete y lucha por los trofeos!",
    champPromoted: "CAMPEÓN Y ASCENDIDO", champion: "CAMPEÓN", promoted: "ASCENDIDO", qualChampions: "CLASIFICADO PARA LA COPA DE CAMPEONES", qualIntl: "CLASIFICADO PARA LA COPA INTERNACIONAL",
    seasonN: "TEMPORADA {n}", finalPlace: "Puesto final", points: "Puntos", wdl: "G-E-P", goalsTile: "Goles", starPlayer: "Estrella de la temporada: {name}",
    titleChampion: "{team} ganó {league}", titlePromoted: "{team} ascendió desde {league}", titleSeason: "{team} terminó la temporada en {league}",
    metaSeason: "Temporada {n}: puesto {pos}, {pts} puntos. ¡Únete al club en Flash Cup!",
    passEyebrow: "SEASON PASS · TEMPORADA {n}", passDone: "¡completó el Season Pass!", passLevel: "llegó al nivel {n}", levelOf: "NIVEL {n} / {total}", passCta: "Gana recompensas jugando cada día.",
    metaPassDoneTitle: "{name} completó el Season Pass", metaPassTitle: "{name} · nivel {n} en el Season Pass", metaPass: "Season Pass, temporada {n}: {pp} puntos. ¡Juega a Flash Cup y desbloquea recompensas!",
    predEyebrow: "PRONÓSTICO GANADOR · {league}", draw: "EMPATE", winOf: "GANA {team}", guessed: "{name} acertó: {pick}", cash: "CASH",
    metaPredTitle: "{name} acertó {home} {hg}–{ag} {away}", metaPred: "Pronóstico ganador: +{cash} cash. ¡Haz tus pronósticos en Flash Cup!",
    notFound: "Esta página no existe.", openInGame: "Abrir en Flash Cup",
    frame: { BRONZE: "Bronce", SILVER: "Plata", GOLD: "Oro", PLATINUM: "Platino", RUBY: "Rubí", SAPPHIRE: "Zafiro", DIAMOND: "Diamante", ELITE: "Élite", LEGEND: "Leyenda" },
  },
  fr: {
    playFree: "JOUE GRATUITEMENT", tbd: "À déterminer", leagueRound: "Journée {n}", cupRound: "Tour {n}", final: "TERMINÉ",
    afterPens: "{s} aux tirs au but", goal: "But", ownGoal: "(csc)", moreGoals: "+{n} buts",
    liveNow: "● EN DIRECT", liveCta: "Entre dans le stade et soutiens ton équipe !", upcomingCta: "Qui gagne ? Fais ton pronostic sur Flash Cup",
    metaMatchFinal: "Score final · {league}. Revis chaque action sur Flash Cup.", metaMatchLive: "En direct en {league}. Entre dans le stade !", metaMatchUpcoming: "{league} · {when}. Qui gagne ?",
    club: "CLUB", clubFallback: "Club Flash Cup", players: "Joueurs", avgLevel: "Niveau moyen", trophies: "Trophées", seasonWdl: "Saison V-N-D", form: "FORME",
    W: "V", D: "N", L: "D", metaTeam: "{sub}. {players} joueurs, {trophies} trophées. Rejoins le club !",
    player: "JOUEUR", playerFallback: "Joueur", lvlShort: "NIV. {n}", freeAgent: "Joueur libre", apps: "Matchs", goals: "Buts", assists: "Passes déc.", avgRating: "Note moyenne",
    metaPlayer: "{pos}{team} · niveau {lvl}. Saison : {apps} matchs, {g} buts, {a} passes décisives.", atTeam: " à {team}",
    invitePill: "INVITATION PERSONNELLE", invites: "t'invite sur Flash Cup", perk1: "Crée ton footballeur et entraîne-le chaque jour", perk2: "Joue des matchs en direct avec ton équipe", perk3: "Grimpe dans la ligue et soulève des trophées", code: "CODE",
    metaInviteTitle: "{name} t'invite sur Flash Cup", metaInvite: "Jeu de foot en ligne gratuit : crée ton footballeur, joue des matchs en direct avec ton équipe et gagne des trophées. Rejoins-moi avec mon invitation !",
    trophyEyebrow: "TROPHÉE · SAISON {n}", bestPlayer: "Meilleur joueur de la ligue", bestPlayerPlace: "{n}e place · meilleur joueur", topScorer: "Meilleur buteur de la ligue", wonBy: "REMPORTÉ PAR", squad: "EFFECTIF",
    metaTrophyTitle: "{who} a remporté {comp}", metaTrophy: "Saison {n} sur Flash Cup. Rejoins-nous et bats-toi pour les trophées !",
    champPromoted: "CHAMPION ET PROMU", champion: "CHAMPION", promoted: "PROMU", qualChampions: "QUALIFIÉ POUR LA COUPE DES CHAMPIONS", qualIntl: "QUALIFIÉ POUR LA COUPE INTERNATIONALE",
    seasonN: "SAISON {n}", finalPlace: "Place finale", points: "Points", wdl: "V-N-D", goalsTile: "Buts", starPlayer: "Star de la saison : {name}",
    titleChampion: "{team} a remporté {league}", titlePromoted: "{team} monte depuis {league}", titleSeason: "{team} a terminé la saison en {league}",
    metaSeason: "Saison {n} : {pos}e place, {pts} points. Rejoins le club sur Flash Cup !",
    passEyebrow: "SEASON PASS · SAISON {n}", passDone: "a terminé le Season Pass !", passLevel: "a atteint le niveau {n}", levelOf: "NIVEAU {n} / {total}", passCta: "Gagne des récompenses en jouant chaque jour.",
    metaPassDoneTitle: "{name} a terminé le Season Pass", metaPassTitle: "{name} · niveau {n} du Season Pass", metaPass: "Season Pass, saison {n} : {pp} points. Joue à Flash Cup et débloque des récompenses !",
    predEyebrow: "PRONOSTIC GAGNANT · {league}", draw: "MATCH NUL", winOf: "VICTOIRE {team}", guessed: "{name} avait vu juste : {pick}", cash: "CASH",
    metaPredTitle: "{name} avait prédit {home} {hg}–{ag} {away}", metaPred: "Pronostic gagnant : +{cash} cash. Fais tes pronostics sur Flash Cup !",
    notFound: "Cette page n'existe pas.", openInGame: "Ouvrir dans Flash Cup",
    frame: { BRONZE: "Bronze", SILVER: "Argent", GOLD: "Or", PLATINUM: "Platine", RUBY: "Rubis", SAPPHIRE: "Saphir", DIAMOND: "Diamant", ELITE: "Élite", LEGEND: "Légende" },
  },
  pt: {
    playFree: "JOGA GRÁTIS", tbd: "A definir", leagueRound: "Jornada {n}", cupRound: "Ronda {n}", final: "FINAL",
    afterPens: "{s} nos penáltis", goal: "Golo", ownGoal: "(ag)", moreGoals: "+{n} golos",
    liveNow: "● AO VIVO", liveCta: "Entra no estádio e apoia a tua equipa!", upcomingCta: "Quem ganha? Faz o teu prognóstico no Flash Cup",
    metaMatchFinal: "Resultado final · {league}. Revê cada lance no Flash Cup.", metaMatchLive: "Ao vivo em {league}. Entra no estádio!", metaMatchUpcoming: "{league} · {when}. Quem ganha?",
    club: "CLUBE", clubFallback: "Clube Flash Cup", players: "Jogadores", avgLevel: "Nível médio", trophies: "Troféus", seasonWdl: "Época V-E-D", form: "FORMA",
    W: "V", D: "E", L: "D", metaTeam: "{sub}. {players} jogadores, {trophies} troféus. Junta-te ao clube!",
    player: "JOGADOR", playerFallback: "Jogador", lvlShort: "NV. {n}", freeAgent: "Jogador livre", apps: "Jogos", goals: "Golos", assists: "Assistências", avgRating: "Nota média",
    metaPlayer: "{pos}{team} · nível {lvl}. Época: {apps} jogos, {g} golos, {a} assistências.", atTeam: " no {team}",
    invitePill: "CONVITE PESSOAL", invites: "convida-te para o Flash Cup", perk1: "Cria o teu futebolista e treina-o todos os dias", perk2: "Joga jogos ao vivo com a tua equipa", perk3: "Sobe na liga e levanta troféus", code: "CÓDIGO",
    metaInviteTitle: "{name} convida-te para o Flash Cup", metaInvite: "Jogo de futebol online grátis: cria o teu futebolista, joga ao vivo com a tua equipa e ganha troféus. Entra pelo meu convite!",
    trophyEyebrow: "TROFÉU · ÉPOCA {n}", bestPlayer: "Melhor jogador da liga", bestPlayerPlace: "{n}.º lugar · melhor jogador", topScorer: "Melhor marcador da liga", wonBy: "GANHO POR", squad: "PLANTEL",
    metaTrophyTitle: "{who} ganhou {comp}", metaTrophy: "Época {n} no Flash Cup. Junta-te e luta por troféus!",
    champPromoted: "CAMPEÃO E PROMOVIDO", champion: "CAMPEÃO", promoted: "PROMOVIDO", qualChampions: "APURADO PARA A TAÇA DOS CAMPEÕES", qualIntl: "APURADO PARA A TAÇA INTERNACIONAL",
    seasonN: "ÉPOCA {n}", finalPlace: "Lugar final", points: "Pontos", wdl: "V-E-D", goalsTile: "Golos", starPlayer: "Estrela da época: {name}",
    titleChampion: "{team} ganhou {league}", titlePromoted: "{team} subiu da {league}", titleSeason: "{team} terminou a época na {league}",
    metaSeason: "Época {n}: {pos}.º lugar, {pts} pontos. Junta-te ao clube no Flash Cup!",
    passEyebrow: "SEASON PASS · ÉPOCA {n}", passDone: "completou o Season Pass!", passLevel: "chegou ao nível {n}", levelOf: "NÍVEL {n} / {total}", passCta: "Ganha recompensas a jogar todos os dias.",
    metaPassDoneTitle: "{name} completou o Season Pass", metaPassTitle: "{name} · nível {n} no Season Pass", metaPass: "Season Pass, época {n}: {pp} pontos. Joga Flash Cup e desbloqueia recompensas!",
    predEyebrow: "PROGNÓSTICO CERTO · {league}", draw: "EMPATE", winOf: "VITÓRIA {team}", guessed: "{name} acertou: {pick}", cash: "CASH",
    metaPredTitle: "{name} acertou {home} {hg}–{ag} {away}", metaPred: "Prognóstico certo: +{cash} cash. Faz os teus prognósticos no Flash Cup!",
    notFound: "Esta página não existe.", openInGame: "Abrir no Flash Cup",
    frame: { BRONZE: "Bronze", SILVER: "Prata", GOLD: "Ouro", PLATINUM: "Platina", RUBY: "Rubi", SAPPHIRE: "Safira", DIAMOND: "Diamante", ELITE: "Elite", LEGEND: "Lenda" },
  },
  ru: {
    playFree: "ИГРАЙ БЕСПЛАТНО", tbd: "Определится", leagueRound: "Тур {n}", cupRound: "Раунд {n}", final: "ФИНАЛ",
    afterPens: "{s} по пенальти", goal: "Гол", ownGoal: "(авт.)", moreGoals: "+{n} голов",
    liveNow: "● В ЭФИРЕ", liveCta: "Заходи на стадион и поддержи свою команду!", upcomingCta: "Кто победит? Сделай прогноз в Flash Cup",
    metaMatchFinal: "Итоговый счёт · {league}. Смотри каждый момент в Flash Cup.", metaMatchLive: "Прямо сейчас в {league}. Заходи на стадион!", metaMatchUpcoming: "{league} · {when}. Кто победит?",
    club: "КЛУБ", clubFallback: "Клуб Flash Cup", players: "Игроки", avgLevel: "Ср. уровень", trophies: "Трофеи", seasonWdl: "Сезон В-Н-П", form: "ФОРМА",
    W: "В", D: "Н", L: "П", metaTeam: "{sub}. Игроков: {players}, трофеев: {trophies}. Вступай в клуб!",
    player: "ИГРОК", playerFallback: "Игрок", lvlShort: "УР. {n}", freeAgent: "Свободный агент", apps: "Матчи", goals: "Голы", assists: "Передачи", avgRating: "Ср. оценка",
    metaPlayer: "{pos}{team} · уровень {lvl}. Сезон: матчей {apps}, голов {g}, передач {a}.", atTeam: ", {team}",
    invitePill: "ЛИЧНОЕ ПРИГЛАШЕНИЕ", invites: "приглашает тебя в Flash Cup", perk1: "Создай футболиста и тренируй его каждый день", perk2: "Играй матчи в прямом эфире со своей командой", perk3: "Поднимайся в лиге и выигрывай трофеи", code: "КОД",
    metaInviteTitle: "{name} приглашает тебя в Flash Cup", metaInvite: "Бесплатная онлайн-игра про футбол: создай футболиста, играй матчи со своей командой и выигрывай трофеи. Заходи по моему приглашению!",
    trophyEyebrow: "ТРОФЕЙ · СЕЗОН {n}", bestPlayer: "Лучший игрок лиги", bestPlayerPlace: "{n}-е место · лучший игрок", topScorer: "Лучший бомбардир лиги", wonBy: "ПОБЕДИТЕЛЬ", squad: "СОСТАВ",
    metaTrophyTitle: "{who}: {comp}", metaTrophy: "Сезон {n} в Flash Cup. Присоединяйся и борись за трофеи!",
    champPromoted: "ЧЕМПИОН И ПОВЫШЕНИЕ", champion: "ЧЕМПИОН", promoted: "ПОВЫШЕНИЕ В КЛАССЕ", qualChampions: "ПУТЁВКА В КУБОК ЧЕМПИОНОВ", qualIntl: "ПУТЁВКА В МЕЖДУНАРОДНЫЙ КУБОК",
    seasonN: "СЕЗОН {n}", finalPlace: "Итоговое место", points: "Очки", wdl: "В-Н-П", goalsTile: "Голы", starPlayer: "Звезда сезона: {name}",
    titleChampion: "{team} — чемпион {league}", titlePromoted: "{team} повышается из {league}", titleSeason: "{team}: сезон в {league}",
    metaSeason: "Сезон {n}: {pos}-е место, очков: {pts}. Вступай в клуб в Flash Cup!",
    passEyebrow: "SEASON PASS · СЕЗОН {n}", passDone: "прошёл Season Pass!", passLevel: "достиг уровня {n}", levelOf: "УРОВЕНЬ {n} / {total}", passCta: "Получай награды, играя каждый день.",
    metaPassDoneTitle: "{name} прошёл Season Pass", metaPassTitle: "{name} · уровень {n} в Season Pass", metaPass: "Season Pass, сезон {n}: {pp} очков. Играй в Flash Cup и открывай награды!",
    predEyebrow: "ВЕРНЫЙ ПРОГНОЗ · {league}", draw: "НИЧЬЯ", winOf: "ПОБЕДА: {team}", guessed: "{name} угадал: {pick}", cash: "CASH",
    metaPredTitle: "{name} угадал {home} {hg}–{ag} {away}", metaPred: "Верный прогноз: +{cash} cash. Делай свои прогнозы в Flash Cup!",
    notFound: "Такой страницы нет.", openInGame: "Открыть в Flash Cup",
    frame: { BRONZE: "Бронза", SILVER: "Серебро", GOLD: "Золото", PLATINUM: "Платина", RUBY: "Рубин", SAPPHIRE: "Сапфир", DIAMOND: "Алмаз", ELITE: "Элита", LEGEND: "Легенда" },
  },
  tr: {
    playFree: "ÜCRETSİZ OYNA", tbd: "Belli değil", leagueRound: "{n}. hafta", cupRound: "{n}. tur", final: "MAÇ SONU",
    afterPens: "penaltılarla {s}", goal: "Gol", ownGoal: "(k.k.)", moreGoals: "+{n} gol",
    liveNow: "● CANLI", liveCta: "Stadyuma gir ve takımını destekle!", upcomingCta: "Kim kazanır? Tahminini Flash Cup'ta yap",
    metaMatchFinal: "Maç sonucu · {league}. Her anı Flash Cup'ta yeniden izle.", metaMatchLive: "{league}'de şu an canlı. Stadyuma gir!", metaMatchUpcoming: "{league} · {when}. Kim kazanır?",
    club: "KULÜP", clubFallback: "Flash Cup kulübü", players: "Oyuncular", avgLevel: "Ort. seviye", trophies: "Kupalar", seasonWdl: "Sezon G-B-M", form: "FORM",
    W: "G", D: "B", L: "M", metaTeam: "{sub}. {players} oyuncu, {trophies} kupa. Kulübe katıl!",
    player: "OYUNCU", playerFallback: "Oyuncu", lvlShort: "SV. {n}", freeAgent: "Serbest oyuncu", apps: "Maç", goals: "Gol", assists: "Asist", avgRating: "Ort. puan",
    metaPlayer: "{pos}{team} · seviye {lvl}. Sezon: {apps} maç, {g} gol, {a} asist.", atTeam: " · {team}",
    invitePill: "KİŞİSEL DAVET", invites: "seni Flash Cup'a davet ediyor", perk1: "Futbolcunu yarat ve her gün antrenman yaptır", perk2: "Takımınla canlı maçlar oyna", perk3: "Ligde yüksel ve kupalar kaldır", code: "KOD",
    metaInviteTitle: "{name} seni Flash Cup'a davet ediyor", metaInvite: "Ücretsiz çevrim içi futbol oyunu: futbolcunu yarat, takımınla canlı maçlar oyna ve kupalar kazan. Davetimle katıl!",
    trophyEyebrow: "KUPA · {n}. SEZON", bestPlayer: "Ligin en iyi oyuncusu", bestPlayerPlace: "{n}. sıra · en iyi oyuncu", topScorer: "Ligin gol kralı", wonBy: "KAZANAN", squad: "KADRO",
    metaTrophyTitle: "{who} {comp} kazandı", metaTrophy: "Flash Cup'ta {n}. sezon. Sen de katıl ve kupalar için savaş!",
    champPromoted: "ŞAMPİYON VE ÜST LİGE ÇIKTI", champion: "ŞAMPİYON", promoted: "ÜST LİGE ÇIKTI", qualChampions: "ŞAMPİYONLAR KUPASI'NA KATILIM", qualIntl: "ULUSLARARASI KUPA'YA KATILIM",
    seasonN: "{n}. SEZON", finalPlace: "Final sırası", points: "Puan", wdl: "G-B-M", goalsTile: "Gol", starPlayer: "Sezonun yıldızı: {name}",
    titleChampion: "{team} {league} şampiyonu", titlePromoted: "{team} {league}'den üst lige çıktı", titleSeason: "{team} sezonu {league}'de tamamladı",
    metaSeason: "{n}. sezon: {pos}. sıra, {pts} puan. Flash Cup'ta kulübe katıl!",
    passEyebrow: "SEASON PASS · {n}. SEZON", passDone: "Season Pass'i tamamladı!", passLevel: "{n}. seviyeye ulaştı", levelOf: "SEVİYE {n} / {total}", passCta: "Her gün oynayarak ödüller kazan.",
    metaPassDoneTitle: "{name} Season Pass'i tamamladı", metaPassTitle: "{name} · Season Pass'te {n}. seviye", metaPass: "Season Pass, {n}. sezon: {pp} puan. Flash Cup oyna ve ödüllerin kilidini aç!",
    predEyebrow: "TUTAN TAHMİN · {league}", draw: "BERABERLİK", winOf: "{team} KAZANIR", guessed: "{name} bildi: {pick}", cash: "CASH",
    metaPredTitle: "{name}, {home} {hg}–{ag} {away} sonucunu bildi", metaPred: "Tutan tahmin: +{cash} cash. Sen de tahminlerini Flash Cup'ta yap!",
    notFound: "Bu sayfa yok.", openInGame: "Flash Cup'ta aç",
    frame: { BRONZE: "Bronz", SILVER: "Gümüş", GOLD: "Altın", PLATINUM: "Platin", RUBY: "Yakut", SAPPHIRE: "Safir", DIAMOND: "Elmas", ELITE: "Elit", LEGEND: "Efsane" },
  },
  ja: {
    playFree: "無料でプレイ", tbd: "未定", leagueRound: "第{n}節", cupRound: "{n}回戦", final: "試合終了",
    afterPens: "PK {s}", goal: "ゴール", ownGoal: "(OG)", moreGoals: "+{n}ゴール",
    liveNow: "● ライブ中", liveCta: "スタジアムに入ってチームを応援しよう！", upcomingCta: "勝つのはどっち？Flash Cupで予想しよう",
    metaMatchFinal: "試合結果 · {league}。Flash Cupで全プレーを振り返ろう。", metaMatchLive: "{league}でライブ中。スタジアムへ！", metaMatchUpcoming: "{league} · {when}。勝つのはどっち？",
    club: "クラブ", clubFallback: "Flash Cupのクラブ", players: "選手", avgLevel: "平均レベル", trophies: "トロフィー", seasonWdl: "シーズン 勝-分-敗", form: "調子",
    W: "勝", D: "分", L: "敗", metaTeam: "{sub}。選手{players}人、トロフィー{trophies}個。クラブに参加しよう！",
    player: "選手", playerFallback: "選手", lvlShort: "Lv. {n}", freeAgent: "フリー", apps: "出場", goals: "ゴール", assists: "アシスト", avgRating: "平均評価",
    metaPlayer: "{pos}{team} · レベル{lvl}。今季: {apps}試合、{g}ゴール、{a}アシスト。", atTeam: " · {team}",
    invitePill: "招待状", invites: "からFlash Cupへの招待", perk1: "自分の選手を作って毎日トレーニング", perk2: "チームと一緒にライブで試合", perk3: "リーグを駆け上がりトロフィーを掲げよう", code: "コード",
    metaInviteTitle: "{name}からFlash Cupへの招待", metaInvite: "無料のオンラインサッカーゲーム：自分の選手を作り、チームとライブで試合をしてトロフィーを獲得しよう。招待から参加してね！",
    trophyEyebrow: "トロフィー · シーズン{n}", bestPlayer: "リーグ最優秀選手", bestPlayerPlace: "{n}位 · 最優秀選手", topScorer: "リーグ得点王", wonBy: "獲得", squad: "メンバー",
    metaTrophyTitle: "{who}が{comp}を獲得", metaTrophy: "Flash Cup シーズン{n}。参加してトロフィーを目指そう！",
    champPromoted: "優勝＆昇格", champion: "優勝", promoted: "昇格", qualChampions: "チャンピオンズカップ出場権", qualIntl: "インターナショナルカップ出場権",
    seasonN: "シーズン{n}", finalPlace: "最終順位", points: "勝点", wdl: "勝-分-敗", goalsTile: "得点", starPlayer: "シーズンのスター: {name}",
    titleChampion: "{team}が{league}で優勝", titlePromoted: "{team}が{league}から昇格", titleSeason: "{team}の{league}でのシーズン",
    metaSeason: "シーズン{n}：{pos}位、勝点{pts}。Flash Cupでクラブに参加しよう！",
    passEyebrow: "SEASON PASS · シーズン{n}", passDone: "Season Passをコンプリート！", passLevel: "レベル{n}に到達", levelOf: "レベル {n} / {total}", passCta: "毎日プレイして報酬をゲットしよう。",
    metaPassDoneTitle: "{name}がSeason Passをコンプリート", metaPassTitle: "{name} · Season Pass レベル{n}", metaPass: "Season Pass シーズン{n}：{pp}ポイント。Flash Cupをプレイして報酬を解放しよう！",
    predEyebrow: "予想的中 · {league}", draw: "引き分け", winOf: "{team}の勝利", guessed: "{name}の予想：{pick}", cash: "CASH",
    metaPredTitle: "{name}が{home} {hg}–{ag} {away}を的中", metaPred: "予想的中：+{cash} cash。Flash Cupで予想しよう！",
    notFound: "このページは存在しません。", openInGame: "Flash Cupで開く",
    frame: { BRONZE: "ブロンズ", SILVER: "シルバー", GOLD: "ゴールド", PLATINUM: "プラチナ", RUBY: "ルビー", SAPPHIRE: "サファイア", DIAMOND: "ダイヤモンド", ELITE: "エリート", LEGEND: "レジェンド" },
  },
  zh: {
    playFree: "免费畅玩", tbd: "待定", leagueRound: "第{n}轮", cupRound: "第{n}轮", final: "全场结束",
    afterPens: "点球 {s}", goal: "进球", ownGoal: "(乌龙)", moreGoals: "+{n}球",
    liveNow: "● 直播中", liveCta: "进入球场，为你的球队加油！", upcomingCta: "谁会赢？在 Flash Cup 做出你的预测",
    metaMatchFinal: "最终比分 · {league}。在 Flash Cup 回看每个精彩瞬间。", metaMatchLive: "{league}正在直播。快进入球场！", metaMatchUpcoming: "{league} · {when}。谁会赢？",
    club: "俱乐部", clubFallback: "Flash Cup 俱乐部", players: "球员", avgLevel: "平均等级", trophies: "奖杯", seasonWdl: "赛季 胜-平-负", form: "状态",
    W: "胜", D: "平", L: "负", metaTeam: "{sub}。{players}名球员，{trophies}座奖杯。加入俱乐部吧！",
    player: "球员", playerFallback: "球员", lvlShort: "等级 {n}", freeAgent: "自由球员", apps: "出场", goals: "进球", assists: "助攻", avgRating: "平均评分",
    metaPlayer: "{pos}{team} · 等级{lvl}。本赛季：{apps}场，{g}球，{a}次助攻。", atTeam: " · {team}",
    invitePill: "专属邀请", invites: "邀请你加入 Flash Cup", perk1: "创建你的球员，每天训练", perk2: "和你的球队一起踢直播比赛", perk3: "在联赛中攀升，捧起奖杯", code: "邀请码",
    metaInviteTitle: "{name}邀请你加入 Flash Cup", metaInvite: "免费在线足球游戏：创建你的球员，与球队一起踢直播比赛，赢得奖杯。通过我的邀请加入吧！",
    trophyEyebrow: "奖杯 · 第{n}赛季", bestPlayer: "联赛最佳球员", bestPlayerPlace: "第{n}名 · 最佳球员", topScorer: "联赛最佳射手", wonBy: "获得者", squad: "阵容",
    metaTrophyTitle: "{who}赢得{comp}", metaTrophy: "Flash Cup 第{n}赛季。加入我们，为奖杯而战！",
    champPromoted: "夺冠并升级", champion: "冠军", promoted: "升级", qualChampions: "获得冠军杯资格", qualIntl: "获得国际杯资格",
    seasonN: "第{n}赛季", finalPlace: "最终排名", points: "积分", wdl: "胜-平-负", goalsTile: "进球", starPlayer: "赛季之星：{name}",
    titleChampion: "{team}夺得{league}冠军", titlePromoted: "{team}从{league}升级", titleSeason: "{team}在{league}的赛季",
    metaSeason: "第{n}赛季：第{pos}名，{pts}分。在 Flash Cup 加入俱乐部！",
    passEyebrow: "SEASON PASS · 第{n}赛季", passDone: "完成了 Season Pass！", passLevel: "达到了第{n}级", levelOf: "等级 {n} / {total}", passCta: "每天游玩即可赢取奖励。",
    metaPassDoneTitle: "{name}完成了 Season Pass", metaPassTitle: "{name} · Season Pass 第{n}级", metaPass: "Season Pass 第{n}赛季：{pp}点。玩 Flash Cup，解锁奖励！",
    predEyebrow: "预测命中 · {league}", draw: "平局", winOf: "{team}获胜", guessed: "{name}猜中了：{pick}", cash: "CASH",
    metaPredTitle: "{name}猜中了 {home} {hg}–{ag} {away}", metaPred: "预测命中：+{cash} cash。在 Flash Cup 做出你的预测！",
    notFound: "页面不存在。", openInGame: "在 Flash Cup 中打开",
    frame: { BRONZE: "青铜", SILVER: "白银", GOLD: "黄金", PLATINUM: "铂金", RUBY: "红宝石", SAPPHIRE: "蓝宝石", DIAMOND: "钻石", ELITE: "精英", LEGEND: "传奇" },
  },
};

/** A supported language code, or the default. Accepts "en", "en-GB", "EN"… */
function normalizeLang(raw) {
  const l = String(raw || "").trim().toLowerCase().slice(0, 2);
  return LANGS.includes(l) ? l : DEFAULT_LANG;
}

const fill = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`)) : String(s));

/** Everything a card builder needs to speak `lang`. */
function cardLocale(rawLang) {
  const lang = normalizeLang(rawLang);
  const locale = LOCALE[lang];
  const strings = STR[lang];
  const game = { ...GAME.en, ...(GAME[lang] || {}) };
  // Upper-casing follows the language (Turkish i → İ) for our own words only:
  // names (teams, players, leagues) are Romanian/Latin and keep a plain I.
  const up = (s) => String(s ?? "").toLocaleUpperCase(locale);
  const upName = (s) => String(s ?? "").toUpperCase();
  const upTemplate = (s) => String(s).split(/(\{\w+\})/).map((p) => (p.startsWith("{") ? p : up(p))).join("");
  const upVars = (vars) => (vars ? Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, upName(v)])) : vars);
  const say = (tmpl, vars, upper) => (upper ? fill(upTemplate(tmpl), upVars(vars)) : fill(tmpl, vars));
  const t = (key, vars, upper) => say(strings[key] ?? STR.en[key] ?? key, vars, upper);
  const g = (key, vars, upper) => say(game[key] ?? key, vars, upper);
  let regions = null;
  try { regions = new Intl.DisplayNames([locale], { type: "region" }); } catch { /* old ICU */ }
  const country = (code) => {
    if (!code || code === "INT") return null;
    try { return regions?.of(String(code).toUpperCase()) || code; } catch { return code; }
  };

  return {
    lang,
    locale,
    ogLocale: OG_LOCALE[lang],
    t,
    up,
    upName,
    /** t() in capitals: the words by the language's rules, the names plainly. */
    tu: (key, vars) => t(key, vars, true),
    num: (n) => Number(n || 0).toLocaleString(locale),
    date: (d, opts) => new Date(d).toLocaleString(locale, opts),
    frame: (tier) => strings.frame[tier] || STR.en.frame[tier] || tier,
    bracket: (code) => (game[`bracket.${code}`] ? g(`bracket.${code}`) : code),
    /** A trophy's name as the game shows it (same rules as the frontend's trophyScopeLabel); `upper` = in capitals. */
    trophyName(tr, upper = false) {
      const c = country(tr.countryCode);
      const name = String(tr.competitionName || "").replace(/\s*[—–-]\s*(sezonul|season)\s+\d+\s*$/i, "");
      switch (tr.competitionType) {
        case "MVP_LIGA": {
          const league = name.replace(/^MVP[^—-]*[—-]\s*/, "").trim() || g("trophy.sc.leagueWord", undefined, upper);
          return g("trophy.sc.mvp", { league }, upper);
        }
        case "CUPA_INTERNA": return c ? g("trophy.sc.natCupCountry", { country: c }, upper) : g("trophy.sc.natCup", undefined, upper);
        case "CUPA_CAMPIONILOR": return g("trophy.sc.championsCup", undefined, upper);
        case "CUPA_INTERNATIONALA": return g("trophy.sc.intlCup", undefined, upper);
        case "SUPERCUPA_NATIONALA": return c ? g("trophy.sc.natSupercupCountry", { country: c }, upper) : g("trophy.sc.natSupercup", undefined, upper);
        case "SUPERCUPA_INTERNATIONALA": return g("trophy.sc.intlSupercup", undefined, upper);
        case "GHETA_AUR": {
          const league = name.includes("—") || / - /.test(name) ? name.replace(/^[^—-]*[—-]\s*/, "").trim() : "";
          if (league) return g("trophy.sc.topScorer", { league }, upper);
          return c ? g("trophy.sc.topScorerCountry", { country: c }, upper) : g("trophy.GHETA_AUR.label", undefined, upper);
        }
        case "LIGA": return g("trophy.sc.champion", { name }, upper);
        default: return (upper ? upName(name) : name) || g("trophy.sc.default", undefined, upper);
      }
    },
  };
}

module.exports = { LANGS, DEFAULT_LANG, normalizeLang, cardLocale };
