import { useEffect, useState } from 'react'
import { api } from '../api'
import { newsItems } from '../data'

// Shared across screens so Home → News → Detail don't refetch or flash.
let cache = null

/** News from the API (admin posts first), built-in list as instant fallback. */
export default function useNews() {
  const [list, setList] = useState(cache || newsItems)

  useEffect(() => {
    let alive = true
    const load = () =>
      api
        .getNews()
        .then((data) => {
          if (!alive || !Array.isArray(data)) return
          cache = data
          setList(data)
        })
        .catch(() => {})
    load()
    window.addEventListener('app:refresh', load)
    return () => {
      alive = false
      window.removeEventListener('app:refresh', load)
    }
  }, [])

  return list
}
