/* Observed-only DouZero temporal state. No network, clocks, opponent deals or clicks. */
export const gameState = (function () {
  'use strict';
  const SEATS = ['self', 'down', 'up'];
  const ROLES = ['landlord', 'landlord_down', 'landlord_up'];
  const RANKS = [3,4,5,6,7,8,9,10,11,12,13,14,17,20,30];
  const copy = value => JSON.parse(JSON.stringify(value));
  const counts = cards => cards.reduce((out, rank) => { out[rank] = (out[rank] || 0) + 1; return out; }, {});
  const signature = cards => cards.join(',');
  const limit = rank => rank >= 20 ? 1 : 4;
  function seat(value) { if (!SEATS.includes(value)) throw Error('invalid seat'); return value; }
  function cards(value, name) {
    if (!Array.isArray(value) || value.some(rank => !Number.isInteger(rank) || !RANKS.includes(rank))) throw Error((name || 'cards') + ': invalid ranks');
    const result = value.slice().sort((a,b) => a-b);
    if (Object.entries(counts(result)).some(([rank,n]) => n > limit(Number(rank)))) throw Error((name || 'cards') + ': deck multiplicity exceeded');
    return result;
  }
  function subtract(source, remove) {
    const result = source.slice();
    for (const rank of remove) { const index = result.indexOf(rank); if (index < 0) throw Error('cards are not in own hand'); result.splice(index,1); }
    return result;
  }
  function roles(landlord) {
    seat(landlord);
    return Object.fromEntries(SEATS.map((_,i) => [SEATS[(SEATS.indexOf(landlord)+i)%3], ROLES[i]]));
  }
  function parseRank(label, labelMap) {
    if (labelMap && Object.prototype.hasOwnProperty.call(labelMap, label)) return Number.isInteger(labelMap[label]) && RANKS.includes(labelMap[label]) ? labelMap[label] : null;
    if (typeof label === 'number') return Number.isInteger(label) && RANKS.includes(label) ? label : null;
    if (typeof label !== 'string') return null;
    const text = label.trim();
    const exact = { '2':17, J:11, Q:12, K:13, A:14, '小王':20, '大王':30, 'small_joker':20, 'big_joker':30 };
    if (Object.prototype.hasOwnProperty.call(exact,text)) return exact[text];
    if (/^(?:[3-9]|10|11|12|13|14|17|20|30)$/.test(text)) return Number(text);
    // Explicit unambiguous suit prefixes only. Never guess joker/color/class IDs.
    const suited = text.match(/^(?:[♠♥♦♣]|spade[_-]|heart[_-]|diamond[_-]|club[_-])([3-9]|10|J|Q|K|A|2)$/);
    return suited ? parseRank(suited[1]) : null;
  }
  const continuous = ranks => ranks.length > 0 && ranks[ranks.length-1] <= 14 && ranks.every((rank,i) => i === 0 || rank === ranks[i-1]+1);
  function combinations(values, length) {
    if (!length) return [[]];
    if (!values.length) return [];
    return combinations(values.slice(1),length-1).map(rest => [values[0],...rest]).concat(combinations(values.slice(1),length));
  }
  function move(value) {
    const valueCards = cards(value);
    const n = valueCards.length, c = counts(valueCards), keys = Object.keys(c).map(Number).sort((a,b)=>a-b);
    const by = amount => keys.filter(rank => c[rank] === amount);
    const result = (type, rank, length) => ({type,rank,length:length||1,size:n});
    if (!n) return result('pass',0);
    if (n===1) return result('single',keys[0]);
    if (n===2 && signature(valueCards)==='20,30') return result('rocket',30);
    if (keys.length===1 && n===2) return result('pair',keys[0]);
    if (keys.length===1 && n===3) return result('triple',keys[0]);
    if (keys.length===1 && n===4) return result('bomb',keys[0]);
    if (n===4 && by(3).length===1) return result('tripleSingle',by(3)[0]);
    if (n===5 && by(3).length===1 && by(2).length===1) return result('triplePair',by(3)[0]);
    if (n>=5 && keys.length===n && continuous(keys)) return result('straight',keys[0],n);
    if (n>=6 && by(2).length===keys.length && continuous(keys)) return result('pairStraight',keys[0],keys.length);
    if (n>=6 && by(3).length===keys.length && continuous(keys)) return result('tripleStraight',keys[0],keys.length);
    if (n===6 && by(4).length===1) return result('fourSingles',by(4)[0]);
    if (n===8 && ((by(4).length===1 && by(2).length===2) || by(4).length===2)) return result('fourPairs',Math.max(...by(4)));
    // Airplane bodies must be consecutive triples without 2/jokers. Wings
    // cannot reuse body ranks; pairs require distinct ranks, singles may pair.
    for (const divisor of [4,5]) {
      const length = n/divisor;
      if (!Number.isInteger(length) || length<2) continue;
      for (const body of combinations(keys.filter(rank => c[rank]===3 && rank<=14),length)) {
        if (!continuous(body)) continue;
        const rest = keys.filter(rank => !body.includes(rank));
        if (divisor===4 && rest.reduce((sum,rank)=>sum+c[rank],0)===length) return result('airplaneSingles',body[0],length);
        if (divisor===5 && rest.length===length && rest.every(rank=>c[rank]===2)) return result('airplanePairs',body[0],length);
      }
    }
    throw Error('invalid card combination');
  }
  function beats(action, rival) {
    if (action.type==='pass') return rival.type!=='pass';
    if (rival.type==='pass') return true;
    if (rival.type==='rocket') return false;
    if (action.type==='rocket') return true;
    if (action.type==='bomb' && rival.type!=='bomb') return true;
    return action.type===rival.type && action.size===rival.size && action.length===rival.length && action.rank>rival.rank;
  }
  function derive(state) {
    const roleMap = roles(state.landlord);
    state.position = roleMap.self;
    state.turn = SEATS[(SEATS.indexOf(state.landlord)+state.history.length)%3];
    state.remaining = Object.fromEntries(SEATS.map(s=>[s,s===state.landlord?20:17]));
    state.played = {self:[],up:[],down:[]};
    for (const event of state.history) { state.remaining[event.seat]-=event.cards.length; state.played[event.seat].push(...event.cards); }
    const known = counts(state.hand.concat(...Object.values(state.played)));
    if (Object.entries(known).some(([rank,n])=>n>limit(Number(rank)))) throw Error('own hand and public plays exceed deck');
    state.unknown = RANKS.flatMap(rank=>Array(limit(rank)-(known[rank]||0)).fill(rank));
    const landlordPlayed = counts(state.played[state.landlord]);
    const unplayedBottom = state.bottom.filter(rank => { if (landlordPlayed[rank]) { landlordPlayed[rank]--; return false; } return true; });
    if (unplayedBottom.length>state.remaining[state.landlord]) throw Error('public bottom exceeds landlord remaining');
    if (state.landlord==='self') subtract(state.hand,unplayedBottom);
    else {
      const reserve = counts(state.hand.concat(state.played.self,state.played.up,state.played.down,unplayedBottom));
      if (Object.entries(reserve).some(([rank,n])=>n>limit(Number(rank)))) throw Error('public bottom conflicts with observed cards');
    }
    state.over = SEATS.some(s=>state.remaining[s]===0);
    return state;
  }
  function createGame(options) {
    if (!options || typeof options!=='object') throw Error('setup required');
    const landlord=seat(options.landlord), hand=cards(options.initialHand,'initialHand'), bottom=cards(options.bottom,'bottom');
    if (hand.length!==(landlord==='self'?20:17)) throw Error('initial hand must be 20 for landlord or 17 for farmer');
    if (bottom.length!==3) throw Error('three original bottom cards required');
    const stableFrames=options.stableFrames===undefined?3:options.stableFrames;
    if (!Number.isInteger(stableFrames)||stableFrames<2||stableFrames>20) throw Error('stableFrames must be 2..20');
    return derive({landlord,initialHand:hand.slice(),hand,bottom,history:[],pending:[],stableFrames,frameId:-1,timestamp:-1,tracking:{},nextPendingId:1,handVerified:true});
  }
  function rival(state) {
    const history=state.history;
    if (!history.length) return [];
    return history[history.length-1].cards.length ? history[history.length-1].cards : (history.length>1?history[history.length-2].cards:[]);
  }
  function recordPlay(state, who, value) {
    seat(who);
    const action=cards(value), next=copy(state);
    if (state.over) throw Error('game is over');
    if (state.history.length>=200) throw Error('history exceeds 200 actions');
    if (who!==state.turn) throw Error('out of turn; missing turns must be explicitly recorded');
    if (!beats(move(action),move(rival(state)))) throw Error(action.length?'action does not beat last move':'cannot pass on a free lead');
    if (action.length>state.remaining[who]) throw Error('play exceeds remaining count');
    if (who==='self') { next.hand=subtract(next.hand,action); next.handVerified=true; }
    next.history.push({seat:who,cards:action});
    if (action.length) {
      const evidence=next.tracking[who]||{key:null,count:0,emitted:null};
      evidence.emitted=signature(action); next.tracking[who]=evidence;
    }
    next.pending=next.pending.filter(item=>!(item.kind==='play'&&item.seat===who&&signature(item.cards)===signature(action)));
    return derive(next);
  }
  function recordPass(state, who) { return recordPlay(state,who,[]); }
  function correct(state, changes) {
    const config=changes||{};
    let next=createGame({landlord:config.landlord===undefined?state.landlord:config.landlord,
      initialHand:config.initialHand===undefined?state.initialHand:config.initialHand,
      bottom:config.bottom===undefined?state.bottom:config.bottom,stableFrames:state.stableFrames});
    for (const event of config.history===undefined?state.history:config.history) next=recordPlay(next,event.seat,event.cards);
    if (config.confirmedHand!==undefined && signature(cards(config.confirmedHand))!==signature(next.hand)) throw Error('confirmed hand inconsistent with complete history');
    // Correction explicitly resets temporal evidence; old overlays must stabilize
    // again, but already seen overlays stay suppressed until a stable clear.
    next.frameId=state.frameId; next.timestamp=state.timestamp;
    next.tracking=copy(state.tracking); next.nextPendingId=state.nextPendingId;
    return next;
  }
  function undo(state) { return correct(state,{history:state.history.slice(0,-1)}); }
  function dismissPending(state,id) {
    const item=state.pending.find(value=>value.id===id);
    if (item && item.kind!=='play') throw Error('hand, bottom, gap or invalid evidence requires explicit history correction');
    const next=copy(state); next.pending=next.pending.filter(value=>value.id!==id); return next;
  }
  function proposal(state,item) {
    if (!state.pending.some(old=>old.kind===item.kind&&old.seat===item.seat&&signature(old.cards)===signature(item.cards))) state.pending.push({id:state.nextPendingId++,...item});
  }
  function observe(state, frame) {
    if (!frame || !Number.isInteger(frame.frameId) || !Number.isFinite(frame.timestamp)) throw Error('frameId/timestamp required');
    if (frame.frameId<=state.frameId || frame.timestamp<state.timestamp) return state;
    let next=copy(state); next.frameId=frame.frameId; next.timestamp=frame.timestamp;
    if (state.timestamp>=0 && frame.timestamp-state.timestamp>3000) {
      proposal(next,{kind:'gap',cards:[],reason:'capture gap exceeds 3000ms; explicitly review complete turn history'});
      Object.values(next.tracking).forEach(item=>{item.count=0;});
    }
    const stable=[];
    for (const region of ['hand','self','up','down','bottom']) {
      if (!frame.regions || !Object.prototype.hasOwnProperty.call(frame.regions,region)) {
        // Missing region is not an empty detection, and breaks stability.
        if (next.tracking[region]) next.tracking[region].count=0;
        continue;
      }
      let value;
      try { value=cards(frame.regions[region],region); }
      catch (error) { proposal(next,{kind:'invalid',seat:region,cards:[],reason:error.message}); continue; }
      const key=signature(value), old=next.tracking[region]||{key:null,count:0,emitted:null};
      old.count=old.key===key?old.count+1:1; old.key=key;
      if (old.count>=next.stableFrames && old.emitted!==key) {
        old.emitted=key; stable.push({region,cards:value});
      }
      next.tracking[region]=old;
    }
    // Collect first, never consume multiple turns from simultaneous stable
    // overlays: spatial detections cannot establish chronological ordering.
    const plays=stable.filter(item=>SEATS.includes(item.region)&&item.cards.length);
    const ambiguous=plays.length>1;
    stable.sort((a,b)=>(a.region==='hand'?1:0)-(b.region==='hand'?1:0));
    for (const item of stable) {
      if (item.region==='hand') {
        next.handVerified=signature(item.cards)===signature(next.hand);
        if (!next.handVerified) proposal(next,{kind:'hand',cards:item.cards,reason:'hand differs from complete accepted history'});
      } else if (item.region==='bottom') {
        if (item.cards.length && signature(item.cards)!==signature(next.bottom)) proposal(next,{kind:'bottom',cards:item.cards,reason:'bottom differs from original public cards'});
      } else if (item.cards.length) {
        const repeated=next.history.some(event=>event.seat===item.region&&signature(event.cards)===signature(item.cards));
        if (repeated || ambiguous || next.pending.length || item.region!==next.turn) {
          const reason=repeated?'possible prior overlay: repeated same-seat cards require explicit confirmation':ambiguous?'simultaneous overlays have unknown order':'out of turn or unresolved evidence; explicit confirmation required';
          proposal(next,{kind:'play',seat:item.region,cards:item.cards,reason});
        } else {
          try { next=recordPlay(next,item.region,item.cards); }
          catch (error) { proposal(next,{kind:'play',seat:item.region,cards:item.cards,reason:error.message}); }
        }
      }
      // Stable clear only rearms identical-card detection. It never records a pass.
    }
    return next;
  }
  function adviceInput(state) {
    if (state.over) return {ok:false,reason:'game is over'};
    if (state.pending.length) return {ok:false,reason:'unresolved observations require confirmation or correction'};
    if (!state.handVerified) return {ok:false,reason:'own hand is not verified'};
    if (state.turn!=='self') return {ok:false,reason:'not our turn'};
    try {
      const checked=correct(state,{});
      return {ok:true,input:{position:checked.position,hand:checked.hand.slice(),three_landlord_cards:checked.bottom.slice(),history:checked.history.map(event=>event.cards.slice())}};
    } catch(error) { return {ok:false,reason:error.message}; }
  }
  return {createGame,observe,recordPlay,recordPass,undo,correct,dismissPending,adviceInput,parseRank,roles,move};
})();
