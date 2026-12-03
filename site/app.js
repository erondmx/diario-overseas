import { firebaseConfig } from "./firebase-config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, getDocs,
  onSnapshot, query, where, serverTimestamp, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// ---------- TEMA (claro/escuro) ----------
(function initTema() {
  let salvo = null;
  try { salvo = localStorage.getItem("tema"); } catch { /* localStorage indisponível */ }
  if (salvo === "light" || salvo === "dark") {
    document.documentElement.setAttribute("data-theme", salvo);
  }
  atualizarIconeTema();
})();

function atualizarIconeTema() {
  const btn = document.getElementById("btnTema");
  if (!btn) return;
  const atual = document.documentElement.getAttribute("data-theme");
  const escuro = atual === "dark" || (!atual && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  btn.textContent = escuro ? "☀️" : "🌙";
}

document.getElementById("btnTema").addEventListener("click", () => {
  const atual = document.documentElement.getAttribute("data-theme");
  const escuroAgora = atual === "dark" || (!atual && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const novo = escuroAgora ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", novo);
  try { localStorage.setItem("tema", novo); } catch { /* localStorage indisponível */ }
  atualizarIconeTema();
});

const turmasCol = collection(db, "turmas");
const alunosCol = collection(db, "alunos");
const registrosCol = collection(db, "registros"); // registros de aula (turma inteira)
const livrosCol = collection(db, "livros");

const DIA_LABEL = {
  segunda: "Segunda", terca: "Terça", quarta: "Quarta",
  quinta: "Quinta", sexta: "Sexta", sabado: "Sábado",
};
const DIA_ORDEM = {
  segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6,
};
const DIA_POR_JS_GETDAY = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
function diaSemanaHoje() {
  return DIA_POR_JS_GETDAY[new Date().getDay()];
}

let state = {
  turmas: [],
  turmaAtivaId: null,
  alunos: [],        // alunos da turma ativa
  registros: [],      // registros de aula da turma ativa
  livros: [],
  view: "linha",
  editandoRegistroId: null,
  editandoRegistroPresencas: null, // presencas do registro em edição (preserva alunos removidos)
  editandoTurmaId: null,
  editandoAlunoId: null,
};

const $ = (id) => document.getElementById(id);
const meuUid = () => auth.currentUser?.uid;
// quem cancelou continua no histórico, mas não entra em novas aulas
const alunosAtivos = () => state.alunos.filter((a) => !a.cancelado);

async function salvarComTratativa(fn) {
  try {
    await fn();
  } catch (err) {
    console.error(err);
    alert("Erro ao salvar: " + (err?.message || err));
  }
}

// ---------- AUTENTICAÇÃO ----------
let unsubTurmas = null;
let unsubLivros = null;

onAuthStateChanged(auth, (user) => {
  pararListeners();
  resetarEstado();
  if (user) {
    $("loginScreen").classList.add("hidden");
    $("appRoot").classList.remove("hidden");
    $("loginErro").classList.add("hidden");
    iniciarListeners();
  } else {
    $("loginScreen").classList.remove("hidden");
    $("appRoot").classList.add("hidden");
  }
});

$("btnLogin").addEventListener("click", async () => {
  const email = $("loginEmail").value.trim();
  const senha = $("loginSenha").value;
  $("loginErro").classList.add("hidden");
  try {
    await signInWithEmailAndPassword(auth, email, senha);
  } catch (err) {
    $("loginErro").textContent = "Não foi possível entrar: " + (err?.message || err);
    $("loginErro").classList.remove("hidden");
  }
});
$("loginSenha").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("btnLogin").click();
});
$("btnSair").addEventListener("click", () => signOut(auth));

function resetarEstado() {
  state.turmas = [];
  state.turmaAtivaId = null;
  state.alunos = [];
  state.registros = [];
  state.livros = [];
  $("turmasList").innerHTML = "";
  $("turmaNome").textContent = "Selecione uma turma";
  $("turmaSub").textContent = "";
  $("statsRow").innerHTML = "";
  $("timelineList").innerHTML = "";
  $("alunosGrid").innerHTML = "";
}

function pararListeners() {
  if (unsubTurmas) { unsubTurmas(); unsubTurmas = null; }
  if (unsubLivros) { unsubLivros(); unsubLivros = null; }
  if (unsubAlunos) { unsubAlunos(); unsubAlunos = null; }
  if (unsubRegistros) { unsubRegistros(); unsubRegistros = null; }
}

// ---------- TURMAS ----------
function iniciarListeners() {
  const uid = meuUid();

  unsubTurmas = onSnapshot(query(turmasCol, where("professorId", "==", uid)), (snap) => {
    state.turmas = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => {
        const diaA = DIA_ORDEM[a.diaSemana] || 99;
        const diaB = DIA_ORDEM[b.diaSemana] || 99;
        if (diaA !== diaB) return diaA - diaB;
        return (a.horario || "").localeCompare(b.horario || "");
      });
    renderTurmasList();
    if (!state.turmaAtivaId && state.turmas.length) {
      const turmaDeHoje = state.turmas.find((t) => t.diaSemana === diaSemanaHoje());
      selecionarTurma((turmaDeHoje || state.turmas[0]).id);
    }
    if (!state.turmas.length) $("emptyState").classList.remove("hidden");
  });

  // livros são um catálogo compartilhado entre todos os professores, não filtra por dono
  unsubLivros = onSnapshot(livrosCol, (snap) => {
    state.livros = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
    renderLivrosLista();
  });
}

function renderTurmasList() {
  $("turmasList").innerHTML = state.turmas.map((t) => `
    <div class="turma-item ${t.id === state.turmaAtivaId ? "active" : ""}" data-id="${t.id}">
      <span class="turma-color-dot" style="background:${t.cor || "#5b8def"}"></span>
      <span class="turma-item-info">
        <div>${escapeHtml(t.nome)}</div>
        <div class="turma-item-sub">${t.diaSemana ? DIA_LABEL[t.diaSemana] : ""}${t.horario ? " " + t.horario : ""}</div>
      </span>
      <button class="turma-edit-btn" data-edit-id="${t.id}" title="Editar turma">✎</button>
    </div>
  `).join("");
  document.querySelectorAll(".turma-item-info, .turma-color-dot").forEach((el) => {
    el.addEventListener("click", () => selecionarTurma(el.closest(".turma-item").dataset.id));
  });
  document.querySelectorAll(".turma-edit-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      abrirModalTurmaEdicao(btn.dataset.editId);
    });
  });
}

let unsubAlunos = null;
let unsubRegistros = null;

function selecionarTurma(id) {
  state.turmaAtivaId = id;
  const t = state.turmas.find((x) => x.id === id);
  $("emptyState").classList.add("hidden");
  $("turmaNome").textContent = t ? t.nome : "Selecione uma turma";
  $("turmaSub").textContent = t
    ? [t.livroNome, t.diaSemana ? DIA_LABEL[t.diaSemana] : "", t.horario].filter(Boolean).join(" · ")
    : "";
  renderTurmasList();

  if (unsubAlunos) unsubAlunos();
  if (unsubRegistros) unsubRegistros();

  unsubAlunos = onSnapshot(query(alunosCol, where("turmaId", "==", id), where("professorId", "==", meuUid())), (snap) => {
    state.alunos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderAll();
  });

  unsubRegistros = onSnapshot(query(registrosCol, where("turmaId", "==", id), where("professorId", "==", meuUid())), (snap) => {
    state.registros = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
    renderAll();
  });
}

// ---------- LIVROS ----------
function renderLivrosLista() {
  $("livrosLista").innerHTML = state.livros.map((l) => `
    <div class="livro-item">
      <span>${escapeHtml(l.nome)}</span>
      <button data-id="${l.id}">Excluir</button>
    </div>
  `).join("") || `<p style="color:var(--text-muted);font-size:13px">Nenhum livro cadastrado ainda.</p>`;
  $("livrosLista").querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!confirm("Excluir este livro?")) return;
      salvarComTratativa(() => deleteDoc(doc(db, "livros", btn.dataset.id)));
    });
  });
}

$("btnGerenciarLivros").addEventListener("click", () => $("modalLivros").classList.remove("hidden"));
$("btnFecharLivros").addEventListener("click", () => $("modalLivros").classList.add("hidden"));
$("btnFecharLivrosX").addEventListener("click", () => $("modalLivros").classList.add("hidden"));
$("btnAdicionarLivro").addEventListener("click", () => salvarComTratativa(async () => {
  const nome = $("fLivroNome").value.trim();
  if (!nome) return;
  await addDoc(livrosCol, { nome, criadoPor: meuUid(), createdAt: serverTimestamp() });
  $("fLivroNome").value = "";
}));

// ---------- TURMAS: criação / edição ----------
$("btnNovaTurma").addEventListener("click", () => {
  if (!state.livros.length) {
    alert("Cadastre ao menos um livro primeiro (botão 📚 Livros).");
    return;
  }
  state.editandoTurmaId = null;
  $("modalTurmaTitulo").textContent = "Nova turma";
  $("fTurmaNome").value = "";
  $("fTurmaCor").value = "#5b8def";
  $("fTurmaDia").value = "sabado";
  $("fTurmaHorario").value = "17:00";
  $("fTurmaTamanho").value = "1";
  $("fTurmaLivro").innerHTML = state.livros.map((l) => `<option value="${l.id}">${escapeHtml(l.nome)}</option>`).join("");
  renderAlunosNomesInputs(1);
  $("fTurmaTamanhoWrap").classList.remove("hidden");
  $("fTurmaAlunosWrap").classList.remove("hidden");
  $("btnExcluirTurma").classList.add("hidden");
  $("btnSalvarTurma").textContent = "Criar";
  $("modalTurma").classList.remove("hidden");
});

function abrirModalTurmaEdicao(turmaId) {
  const t = state.turmas.find((x) => x.id === turmaId);
  if (!t) return;
  state.editandoTurmaId = turmaId;
  $("modalTurmaTitulo").textContent = "Editar turma";
  $("fTurmaNome").value = t.nome || "";
  $("fTurmaCor").value = t.cor || "#5b8def";
  $("fTurmaDia").value = t.diaSemana || "sabado";
  $("fTurmaHorario").value = t.horario || "17:00";
  $("fTurmaLivro").innerHTML = state.livros.map((l) => `<option value="${l.id}">${escapeHtml(l.nome)}</option>`).join("");
  $("fTurmaLivro").value = t.livroId || "";
  $("fTurmaTamanhoWrap").classList.add("hidden");
  $("fTurmaAlunosWrap").classList.add("hidden");
  $("btnExcluirTurma").classList.remove("hidden");
  $("btnSalvarTurma").textContent = "Salvar";
  $("modalTurma").classList.remove("hidden");
}

$("btnCancelarTurma").addEventListener("click", () => $("modalTurma").classList.add("hidden"));
$("btnFecharTurmaX").addEventListener("click", () => $("modalTurma").classList.add("hidden"));
$("fTurmaTamanho").addEventListener("change", () => renderAlunosNomesInputs(Number($("fTurmaTamanho").value)));

function renderAlunosNomesInputs(qtd) {
  $("fTurmaAlunosNomes").innerHTML = Array.from({ length: qtd }, (_, i) => `
    <input type="text" class="fAlunoNomeTurma" placeholder="Nome do aluno ${i + 1}" />
  `).join("");
}

$("btnSalvarTurma").addEventListener("click", () => salvarComTratativa(async () => {
  const nome = $("fTurmaNome").value.trim();
  const livroId = $("fTurmaLivro").value;
  const livro = state.livros.find((l) => l.id === livroId);

  if (state.editandoTurmaId) {
    if (!nome || !livro) { alert("Preencha o nome da turma e o livro."); return; }
    await updateDoc(doc(db, "turmas", state.editandoTurmaId), {
      nome,
      cor: $("fTurmaCor").value,
      livroId,
      livroNome: livro.nome,
      diaSemana: $("fTurmaDia").value,
      horario: $("fTurmaHorario").value,
    });
    $("modalTurma").classList.add("hidden");
    selecionarTurma(state.editandoTurmaId);
    return;
  }

  const nomesAlunos = Array.from(document.querySelectorAll(".fAlunoNomeTurma"))
    .map((el) => el.value.trim())
    .filter(Boolean);

  if (!nome || !livro || !nomesAlunos.length) {
    alert("Preencha o nome da turma, o livro e o nome de todos os alunos.");
    return;
  }

  const batch = writeBatch(db);
  const turmaRef = doc(turmasCol);
  batch.set(turmaRef, {
    nome,
    cor: $("fTurmaCor").value,
    livroId,
    livroNome: livro.nome,
    diaSemana: $("fTurmaDia").value,
    horario: $("fTurmaHorario").value,
    professorId: meuUid(),
    createdAt: serverTimestamp(),
  });
  nomesAlunos.forEach((nomeAluno) => {
    const alunoRef = doc(alunosCol);
    batch.set(alunoRef, { turmaId: turmaRef.id, nome: nomeAluno, professorId: meuUid(), createdAt: serverTimestamp() });
  });
  await batch.commit();

  $("modalTurma").classList.add("hidden");
  selecionarTurma(turmaRef.id);
}));

$("btnExcluirTurma").addEventListener("click", () => salvarComTratativa(async () => {
  if (!state.editandoTurmaId) return;
  if (!confirm("Excluir esta turma? Os alunos e o histórico de aulas dela não serão apagados automaticamente.")) return;
  await deleteDoc(doc(db, "turmas", state.editandoTurmaId));
  $("modalTurma").classList.add("hidden");
  state.turmaAtivaId = null;
}));

// ---------- ALUNOS (adicionar/editar/excluir na turma já existente) ----------
$("btnNovoAluno").addEventListener("click", () => abrirModalAluno());
$("btnCancelarAluno").addEventListener("click", () => $("modalAluno").classList.add("hidden"));
$("btnFecharAlunoX").addEventListener("click", () => $("modalAluno").classList.add("hidden"));

function abrirModalAluno(aluno = null) {
  if (!aluno && alunosAtivos().length >= 4) { alert("Máximo de 4 alunos por turma."); return; }
  state.editandoAlunoId = aluno ? aluno.id : null;
  $("modalAlunoTitulo").textContent = aluno ? "Editar aluno" : "Adicionar aluno";
  $("fAlunoNome").value = aluno?.nome || "";
  $("btnExcluirAluno").classList.toggle("hidden", !aluno);
  $("btnSalvarAluno").textContent = aluno ? "Salvar" : "Adicionar";
  $("btnAlternarCancelado").classList.toggle("hidden", !aluno);
  $("btnAlternarCancelado").textContent = aluno?.cancelado ? "Reativar aluno" : "Marcar como cancelado";
  $("modalAluno").classList.remove("hidden");
}

$("btnSalvarAluno").addEventListener("click", () => salvarComTratativa(async () => {
  const nome = $("fAlunoNome").value.trim();
  if (!nome || !state.turmaAtivaId) return;
  if (state.editandoAlunoId) {
    await updateDoc(doc(db, "alunos", state.editandoAlunoId), { nome });
  } else {
    await addDoc(alunosCol, { turmaId: state.turmaAtivaId, nome, professorId: meuUid(), createdAt: serverTimestamp() });
  }
  $("modalAluno").classList.add("hidden");
}));

$("btnAlternarCancelado").addEventListener("click", () => salvarComTratativa(async () => {
  const aluno = state.alunos.find((a) => a.id === state.editandoAlunoId);
  if (!aluno) return;
  if (aluno.cancelado && alunosAtivos().length >= 4) { alert("Máximo de 4 alunos por turma."); return; }
  await updateDoc(doc(db, "alunos", aluno.id), { cancelado: !aluno.cancelado });
  $("modalAluno").classList.add("hidden");
}));

$("btnExcluirAluno").addEventListener("click", () => salvarComTratativa(async () => {
  if (!state.editandoAlunoId) return;
  if (!confirm("Excluir este aluno da turma? As aulas passadas continuam mostrando o nome como (removido), mas o resumo de frequência some.")) return;
  await deleteDoc(doc(db, "alunos", state.editandoAlunoId));
  $("modalAluno").classList.add("hidden");
}));

function renderAlunos() {
  const totalAulas = state.registros.length;
  const ultimoRegistro = state.registros[0]; // já ordenado, mais recente primeiro

  $("alunosGrid").innerHTML = `
    ${ultimoRegistro ? `
      <div class="aluno-card aluno-card-wide progresso-turma-card">
        <div class="aluno-atual-label">Onde a turma parou (${formatDate(ultimoRegistro.data)})</div>
        <div class="aluno-atual-conteudo">${escapeHtml(ultimoRegistro.descricao)}</div>
        <span class="status-pill ${ultimoRegistro.status}">${statusLabel(ultimoRegistro.status)}</span>
        ${obsHtml(ultimoRegistro)}
      </div>
    ` : ""}
    ${[...state.alunos].sort((a, b) => !!a.cancelado - !!b.cancelado).map((a) => {
      const registrosDoAluno = state.registros.filter((r) => r.presencas?.[a.id]);
      const totalDoAluno = registrosDoAluno.length;
      const presencas = registrosDoAluno.filter((r) => r.presencas[a.id].presente).length;
      const faltas = totalDoAluno - presencas;
      const pct = totalDoAluno ? Math.round((presencas / totalDoAluno) * 100) : 0;
      return `
        <div class="aluno-card aluno-card-click ${a.cancelado ? "cancelado" : ""}" data-id="${a.id}">
          <div class="aluno-card-head">
            <div class="aluno-avatar">${escapeHtml((a.nome[0] || "?")).toUpperCase()}</div>
            <div>
              <div class="aluno-nome">${escapeHtml(a.nome)} ${a.cancelado ? `<span class="status-pill cancelado">Cancelado</span>` : ""}</div>
              <div class="aluno-sub">${presencas} presença(s) · ${faltas} falta(s)</div>
            </div>
            <button class="aluno-edit-btn" data-edit-id="${a.id}" title="Editar aluno">✎</button>
          </div>
          <div class="aluno-atual"><span class="aluno-sub">Frequência: <strong>${pct}%</strong> (${totalDoAluno} aula${totalDoAluno === 1 ? "" : "s"} no total)</span></div>
        </div>
      `;
    }).join("") || `<p style="color:var(--text-muted)">Nenhum aluno ainda.</p>`}
  `;
  document.querySelectorAll(".aluno-edit-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const a = state.alunos.find((x) => x.id === btn.dataset.editId);
      if (a) abrirModalAluno(a);
    });
  });
  document.querySelectorAll(".aluno-card-click").forEach((card) => {
    card.addEventListener("click", () => abrirHistoricoAluno(card.dataset.id));
  });
}

// ---------- HISTÓRICO DE PRESENÇA POR ALUNO ----------
function abrirHistoricoAluno(alunoId) {
  const aluno = state.alunos.find((a) => a.id === alunoId);
  if (!aluno) return;
  $("modalHistoricoAlunoTitulo").textContent = `Histórico — ${aluno.nome}`;

  const registrosDoAluno = state.registros.filter((r) => r.presencas?.[alunoId]);
  $("historicoAlunoLista").innerHTML = registrosDoAluno.map((r) => {
    const info = r.presencas[alunoId];
    return `
      <div class="historico-item">
        <div class="historico-item-data">${formatDate(r.data)}${r.hora ? " · " + escapeHtml(r.hora) : ""}</div>
        <div>
          <span class="status-pill ${info.presente ? "concluida" : "falta"}">${info.presente ? "Presente" : "Faltou"}</span>
          ${!info.presente && info.motivo ? `<span class="historico-motivo">${escapeHtml(info.motivo)}</span>` : ""}
        </div>
      </div>
    `;
  }).join("") || `<p style="color:var(--text-muted)">Nenhuma aula registrada para este aluno ainda.</p>`;

  $("modalHistoricoAluno").classList.remove("hidden");
}
$("btnFecharHistoricoAluno").addEventListener("click", () => $("modalHistoricoAluno").classList.add("hidden"));
$("btnFecharHistoricoAlunoX").addEventListener("click", () => $("modalHistoricoAluno").classList.add("hidden"));

// ---------- REGISTROS DE AULA ----------
$("btnNovaTarefa").addEventListener("click", () => abrirModalRegistro());
$("btnCancelarTarefa").addEventListener("click", () => $("modalTarefa").classList.add("hidden"));
$("btnFecharTarefaX").addEventListener("click", () => $("modalTarefa").classList.add("hidden"));

function abrirModalRegistro(registro = null) {
  if (!state.turmaAtivaId) { alert("Selecione ou crie uma turma primeiro."); return; }
  // aula antiga continua mostrando quem participou dela, mesmo que tenha cancelado depois
  const alunosDaAula = state.alunos.filter((a) => !a.cancelado || registro?.presencas?.[a.id]);
  if (!registro && !alunosDaAula.length) { alert("Esta turma não tem aluno ativo. Adicione ou reative um na aba Resumo por aluno."); return; }

  state.editandoRegistroId = registro ? registro.id : null;
  state.editandoRegistroPresencas = registro?.presencas || null;
  $("modalTarefaTitulo").textContent = registro ? "Editar aula" : "Registrar aula";

  $("fPresencas").innerHTML = alunosDaAula.map((a) => {
    const info = registro?.presencas?.[a.id];
    const presente = info ? info.presente : true;
    const motivo = info?.motivo || "";
    return `
      <div class="presenca-row" data-id="${a.id}">
        <label class="presenca-chip ${presente ? "presente" : ""}">
          <input type="checkbox" class="fPresencaAluno" data-id="${a.id}" ${presente ? "checked" : ""} />
          ${escapeHtml(a.nome)}
        </label>
        <input type="text" class="fMotivoAluno ${presente ? "hidden" : ""}" data-id="${a.id}"
          placeholder="Motivo da falta (opcional)" value="${escapeHtml(motivo)}" />
      </div>
    `;
  }).join("");
  $("fPresencas").querySelectorAll(".fPresencaAluno").forEach((cb) => {
    cb.addEventListener("change", () => {
      cb.closest(".presenca-chip").classList.toggle("presente", cb.checked);
      cb.closest(".presenca-row").querySelector(".fMotivoAluno").classList.toggle("hidden", cb.checked);
    });
  });

  $("fDescricao").value = registro?.descricao || "";
  $("fStatus").value = registro?.status || "andamento";
  $("fData").value = registro?.data || new Date().toISOString().slice(0, 10);
  $("fHora").value = registro?.hora || "";
  $("fObs").value = registro?.observacao || "";

  $("btnExcluirTarefa").classList.toggle("hidden", !registro);
  $("modalTarefa").classList.remove("hidden");
}

$("btnSalvarTarefa").addEventListener("click", () => salvarComTratativa(async () => {
  // parte da lista atual de alunos + preserva quem já foi removido da turma
  const presencas = { ...(state.editandoRegistroPresencas || {}) };
  document.querySelectorAll(".fPresencaAluno").forEach((cb) => {
    const id = cb.dataset.id;
    const aluno = state.alunos.find((a) => a.id === id);
    const presente = cb.checked;
    const motivoInput = document.querySelector(`.fMotivoAluno[data-id="${id}"]`);
    presencas[id] = {
      nome: aluno?.nome || "",
      presente,
      motivo: presente ? "" : (motivoInput?.value.trim() || ""),
    };
  });

  const payload = {
    turmaId: state.turmaAtivaId,
    descricao: $("fDescricao").value.trim(),
    status: $("fStatus").value,
    data: $("fData").value,
    hora: $("fHora").value.trim(),
    observacao: $("fObs").value.trim(),
    presencas,
  };
  if (!payload.descricao) { alert("Descreva a página/conteúdo da aula."); return; }

  if (state.editandoRegistroId) {
    await updateDoc(doc(db, "registros", state.editandoRegistroId), payload);
  } else {
    await addDoc(registrosCol, { ...payload, professorId: meuUid(), createdAt: serverTimestamp() });
  }
  $("modalTarefa").classList.add("hidden");
}));

$("btnExcluirTarefa").addEventListener("click", () => salvarComTratativa(async () => {
  if (!state.editandoRegistroId) return;
  if (!confirm("Excluir esta aula?")) return;
  await deleteDoc(doc(db, "registros", state.editandoRegistroId));
  $("modalTarefa").classList.add("hidden");
}));

// ---------- VIEWS ----------
document.querySelectorAll(".view-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.view = btn.dataset.view;
    document.querySelectorAll(".view-btn").forEach((b) => b.classList.toggle("active", b === btn));
    $("viewLinha").classList.toggle("hidden", state.view !== "linha");
    $("viewAlunos").classList.toggle("hidden", state.view !== "alunos");
  });
});

function renderAll() {
  renderStats();
  renderTimeline();
  renderAlunos();
}

function renderStats() {
  const totalAulas = state.registros.length;
  const totalMin = state.registros.reduce((sum, r) => sum + parseMinutos(r.hora), 0);
  // pendência só conta enquanto a aula não foi concluída
  const pendencias = state.registros.filter((r) => r.observacao && r.status !== "concluida").length;
  $("statsRow").innerHTML = `
    <div class="stat-card"><div class="stat-value">${alunosAtivos().length}</div><div class="stat-label">Alunos</div></div>
    <div class="stat-card"><div class="stat-value">${totalAulas}</div><div class="stat-label">Aulas registradas</div></div>
    <div class="stat-card"><div class="stat-value">${formatMinutos(totalMin)}</div><div class="stat-label">Tempo total de aula</div></div>
    <div class="stat-card"><div class="stat-value">${pendencias}</div><div class="stat-label">Com pendência p/ próxima aula</div></div>
  `;
}

function renderTimeline() {
  $("timelineList").innerHTML = state.registros.map((r) => {
    const entradas = Object.entries(r.presencas || {});
    const tags = entradas.map(([alunoId, info]) => {
      const ativo = state.alunos.some((a) => a.id === alunoId);
      const nome = escapeHtml(info.nome || "?") + (ativo ? "" : " (removido)");
      if (info.presente) return `<span class="presenca-tag ok">✓ ${nome}</span>`;
      return `<span class="presenca-tag falta">✗ ${nome}${info.motivo ? ": " + escapeHtml(info.motivo) : ""}</span>`;
    }).join("");
    return `
      <div class="timeline-item" data-id="${r.id}">
        <div class="timeline-left">
          <span class="status-pill ${r.status}">${statusLabel(r.status)}</span>
          <div>
            <div>${escapeHtml(r.descricao)}</div>
            <div class="timeline-presencas">${tags}</div>
            ${obsHtml(r)}
          </div>
        </div>
        <div class="timeline-date">${formatDate(r.data)}${r.hora ? " · " + escapeHtml(r.hora) : ""}</div>
      </div>
    `;
  }).join("") || `<p style="color:var(--text-muted)">Nenhuma aula registrada ainda.</p>`;
  bindTimelineClicks();
}

function bindTimelineClicks() {
  document.querySelectorAll(".timeline-item").forEach((el) => {
    el.addEventListener("click", () => {
      const r = state.registros.find((x) => x.id === el.dataset.id);
      if (r) abrirModalRegistro(r);
    });
  });
}

// observação da aula: pendente (laranja, ⚠) se a aula não foi concluída; resolvida (cinza, ✓) se foi
function obsHtml(r) {
  if (!r.observacao) return "";
  if (r.status === "concluida") {
    return `<div class="task-obs resolvida">✓ Resolvido: ${escapeHtml(r.observacao)}</div>`;
  }
  return `<div class="task-obs">⚠ Próxima aula: ${escapeHtml(r.observacao)}</div>`;
}

function statusLabel(s) {
  return { andamento: "Em andamento", concluida: "Concluída" }[s] || s;
}
function formatDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
function parseMinutos(hora) {
  if (!hora) return 0;
  const h = hora.match(/(\d+(?:[.,]\d+)?)\s*h/i);
  const m = hora.match(/(\d+)\s*min/i);
  let total = 0;
  if (h) total += parseFloat(h[1].replace(",", ".")) * 60;
  if (m) total += parseInt(m[1], 10);
  if (!h && !m) {
    const n = parseFloat(hora.replace(",", "."));
    if (!isNaN(n)) total = n; // assume minutos se só número
  }
  return total;
}
function formatMinutos(min) {
  if (!min) return "0min";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}h${m ? m + "min" : ""}` : `${m}min`;
}
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- MIGRAÇÃO ÚNICA: vincular dados antigos (sem professorId) ao usuário logado ----------
// Rode uma vez pelo console do navegador (F12 → Console): migrarDadosAntigos()
// Só funciona enquanto as regras do Firestore ainda permitirem escrita sem checar professorId.
window.migrarDadosAntigos = async function () {
  const uid = meuUid();
  if (!uid) { console.error("Faça login primeiro."); return; }
  const colecoes = ["turmas", "alunos", "registros", "livros"];
  for (const nome of colecoes) {
    const snap = await getDocs(collection(db, nome));
    const semDono = snap.docs.filter((d) => !d.data().professorId);
    if (semDono.length) {
      const batch = writeBatch(db);
      semDono.forEach((d) => batch.update(d.ref, { professorId: uid }));
      await batch.commit();
    }
    console.log(`${nome}: ${semDono.length} documento(s) vinculado(s) a você.`);
  }
  console.log("Migração concluída. Recarregue a página.");
};
