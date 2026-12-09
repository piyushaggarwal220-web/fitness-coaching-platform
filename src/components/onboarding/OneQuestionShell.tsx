'use client'

import type { ReactNode } from 'react'
import styles from './OneQuestionShell.module.css'

export function OneQuestionShell(props: {
  questionKey: string
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className={styles.shell}>
      <div key={props.questionKey} className={styles.enter}>
        <h2 className={styles.title}>{props.title}</h2>
        {props.hint ? <p className={styles.hint}>{props.hint}</p> : null}
        <div className={styles.body}>{props.children}</div>
      </div>
    </div>
  )
}
