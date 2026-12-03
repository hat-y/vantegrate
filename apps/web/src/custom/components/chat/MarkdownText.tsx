'use client';

/**
 * MarkdownText — renderer seguro de Markdown para los mensajes del chat.
 *
 * Stack:
 *   - react-markdown  → parser AST.
 *   - remark-gfm      → GitHub Flavored Markdown (tablas, listas tarea,
 *                       strikethrough, autolinks).
 *   - rehype-sanitize → sanitiza HTML resultante contra XSS.
 *
 * El texto del mensaje viene del back-end (que a su vez viene de
 * ManyChat / agente). Aunque confiamos en el pipeline, sanitizamos
 * siempre por las dudas.
 *
 * Los `components` custom mapean cada tag a clases de Tailwind para
 * que el renderizado se vea consistente con las burbujas del chat:
 *
 *   - `isOutbound` cambia el palette a violeta (agente) vs slate (cliente).
 *   - `code` se renderiza con fondo translúcido para que se vea bien
 *     sobre ambos palettes.
 *   - Los `<a>` se abren en pestaña nueva con `rel="noopener noreferrer"`.
 */

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';

interface MarkdownTextProps {
  text: string;
  isOutbound: boolean;
}

export default function MarkdownText({ text, isOutbound }: MarkdownTextProps) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={{
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          ul: ({ children }) => (
            <ul className="list-disc list-outside ml-5 my-1 space-y-0.5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal list-outside ml-5 my-1 space-y-0.5">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          h1: ({ children }) => <h1 className="text-base font-semibold mt-1.5 mb-1">{children}</h1>,
          h2: ({ children }) => <h2 className="text-base font-semibold mt-1.5 mb-1">{children}</h2>,
          h3: ({ children }) => <h3 className="text-sm font-semibold mt-1.5 mb-1">{children}</h3>,
          blockquote: ({ children }) => (
            <blockquote
              className={`border-l-2 pl-2 my-1 italic ${
                isOutbound ? 'border-primary-soft' : 'border-border-subtle'
              }`}
            >
              {children}
            </blockquote>
          ),
          code: ({ children, className }) => {
            const isBlock = className?.startsWith('language-');
            if (isBlock) {
              return (
                <code
                  className={`block text-xs font-mono px-3 py-2 rounded-lg my-1 overflow-x-auto whitespace-pre ${
                    isOutbound
                    ? 'bg-primary/30 text-primary-soft'
                    : 'bg-surface-alt text-text-main'
                  }`}
                >
                  {children}
                </code>
              );
            }
            return (
              <code
                className={`text-[12px] font-mono px-1 py-0.5 rounded ${
                  isOutbound
                    ? 'bg-primary/30 text-primary-soft'
                    : 'bg-surface-alt text-text-main'
                }`}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => <pre className="my-1">{children}</pre>,
          a: ({ children, href }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className={`underline underline-offset-2 ${
                isOutbound ? 'text-primary-soft hover:text-white' : 'text-primary hover:text-primary/80'
              }`}
            >
              {children}
            </a>
          ),
          hr: () => (
            <hr
              className={`my-2 border-0 border-t ${
                isOutbound ? 'border-primary-soft/60' : 'border-border-subtle'
              }`}
            />
          ),
          table: ({ children }) => (
            <div className="my-1 overflow-x-auto">
              <table className="text-xs border-collapse">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th
              className={`px-2 py-1 border text-left font-semibold ${
                isOutbound
                    ? 'border-primary-soft/40 bg-primary/20'
                    : 'border-border-subtle bg-surface-alt'
              }`}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              className={`px-2 py-1 border ${
                isOutbound ? 'border-primary-soft/60' : 'border-border-subtle'
              }`}
            >
              {children}
            </td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}