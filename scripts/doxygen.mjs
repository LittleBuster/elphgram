/**
 * @file doxygen.mjs
 * @brief Переводит объявления TypeScript в сигнатуры IDL для входного фильтра Doxygen.
 */
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

using api = new API()
using lease = api.createSourceFileFromFile(resolve(process.argv[2]))
const file = lease.sourceFile
const lines = file.text.split('\n').fill('')

/**
 * @brief Сохраняет номера строк для ссылок на исходный TypeScript.
 * @param position Смещение объявления в исходнике.
 * @param text Фрагмент IDL или комментарий Doxygen.
 */
function emit(position, text) {
  const { line } = file.getLineAndCharacterOfPosition(position)
  for (const [i, part] of text.split('\n').entries()) lines[line + i] += part
}

/** @param node Узел, комментарии которого нужно оставить в документации. */
function comments(node) {
  for (const doc of node.jsDoc ?? []) {
    // У нескольких модулей одинаковые имена файлов, например index.ts.
    emit(doc.getStart(), doc.getText().replace(/@file[ \t]+\S+\.(?:ts|mjs)\b/, '@file'))
  }
}

/**
 * @param node Аннотация типа, если она указана явно.
 * @returns Представление типа для IDL. Полные выражения типов остаются в исходнике.
 */
function type(node) {
  if (!node) return 'auto'
  if (ts.isFunctionTypeNode(node)) return 'Function'
  const text = node.getText()
  return /^[\w.<>[\], ]+$/.test(text) ? text : 'auto'
}

/**
 * @brief Заменяет реализацию объявлением, сохраняя имена параметров.
 * @param node Функция, метод или конструктор.
 * @param owner Имя класса для конструктора.
 */
function signature(node, owner = '') {
  const args = node.parameters.map(p => `${type(p.type)} ${p.name.getText()}`)
  const name = ts.isConstructorDeclaration(node) ? owner : `${type(node.type)} ${node.name.getText()}`
  emit(node.getStart(), `${name}(${args.join(', ')});`)
}

/**
 * @brief Выводит класс, интерфейс или псевдоним объекта вместе с полями и методами.
 * @param node Именованное объявление.
 * @param body Узел со списком членов типа.
 */
function compound(node, body) {
  const name = node.name.getText()
  const kind = ts.isClassDeclaration(node) ? 'class' : 'interface'
  const base = node.heritageClauses?.[0]?.types.map(t => t.getText()).join(', ')
  emit(node.getStart(), `${kind} ${name}${base ? ` : ${base}` : ''} {`)
  for (const member of body.members) {
    if (kind === 'class') {
      const privateMember = member.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword)
      emit(member.pos, privateMember ? 'private: ' : 'public: ')
    }
    comments(member)
    if (member.parameters) signature(member, name)
    else if (member.name) emit(member.getStart(), `${type(member.type)} ${member.name.getText()};`)
  }
  emit(node.end, '};')
}

for (const node of file.statements) {
  comments(node)
  if (ts.isFunctionDeclaration(node)) signature(node)
  else if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) compound(node, node)
  else if (ts.isTypeAliasDeclaration(node)) {
    if (ts.isTypeLiteralNode(node.type)) compound(node, node.type)
    else emit(node.getStart(), `typedef ${type(node.type)} ${node.name.getText()};`)
  } else if (
    ts.isVariableStatement(node) &&
    node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
  ) {
    for (const item of node.declarationList.declarations) {
      emit(item.getStart(), `const ${type(item.type)} ${item.name.getText()};`)
    }
  }
}
process.stdout.write(lines.join('\n'))
